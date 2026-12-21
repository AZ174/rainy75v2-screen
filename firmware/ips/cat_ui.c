/* SPDX-License-Identifier: MIT */
/* Rendering the approved 320x172 prototype into the original IPS GIF surface. */
#include "cat_game.h"
#include "cache_font.h"
#include "ui_assets.h"

typedef struct { u32 start; u16 palette, x, y, w, h, palette_bytes; } CatSprite;
typedef struct { u16 code, x, y; u8 left, right, cap, hide_left, hide_right; } CatKey;
typedef struct { u16 code; u8 small, large; } CatGlyph;
#include "cat_assets.h"
#include "cat_menu_zh.h"

const RainyThemeSlot r75_theme __attribute__((section(".rodata.r75_theme"),used)) = R75_THEME_INIT;
#define R32(a) (*(volatile u32*)(a))
#define R16(a) (*(volatile u16*)(a))
#define R8(a) (*(volatile u8*)(a))
#define LCD_BUSY R32(0x20001c6cu)
#define LCD_TRANSFER_MS R32(0x20001c74u)
#define WIDTH 320
#define HEIGHT 172
#define PAW_X 150
#define PAW_Y 72
#define PAW_W (WIDTH-PAW_X)
#define PAW_H (HEIGHT-PAW_Y)
#define CARD_X 18
#define CARD_Y 28
#define CARD_W 64
#define CARD_H 60
#define BATTERY_SHIFT 1
#define MODE_LEFT_LINE (67+BATTERY_SHIFT)
#define MODE_RIGHT_LINE 119
#define CAPS_SYNC_TIMEOUT_MS 4000u
#define MENU_IDLE_MS 11000u
#define MENU_BAND_ROWS 16u
#define STATUS_ROWS 20u
#define STATUS_BAND_ROWS 5u
#define PANEL_BRIGHTNESS R8(0x2003edacu)
#define SET_PANEL_BRIGHTNESS ((void(*)(unsigned))0x0805acadu)

enum { MENU_CLOSED, MENU_SCREEN, MENU_LIGHT, MENU_EFFECT, MENU_VOLUME, MENU_MEDIA,
       MENU_SCREEN_EDIT, MENU_LIGHT_EDIT, MENU_EFFECT_EDIT, MENU_VOLUME_EDIT, MENU_MEDIA_EDIT,
       MENU_LAYOUT, MENU_CONNECTION, MENU_LAYOUT_EDIT, MENU_CONNECTION_EDIT };
#define PAW_PIXELS (PAW_W*PAW_H)
#define CARD_PIXELS (CARD_W*CARD_H)
#define FRAME_PIXELS (WIDTH*HEIGHT)
#define FIRST_BAND 60u
#define NEXT_BAND 56u
#define COPY_BYTES ((void(*)(void *,const void *,unsigned))0x08036d41u)
#define FIL_BYTES 0x1028u
#define CAT_FILE_ALLOC ((void *(*)(unsigned))0x08025c09u)
#define CAT_FILE_FREE ((void (*)(void *))0x0802ab35u)
#define CAT_FILE_OPEN ((unsigned (*)(void *, const char *, unsigned))0x0803c805u)
#define CAT_FILE_READ ((unsigned (*)(void *, void *, unsigned, unsigned *))0x0803ccc9u)
#define CAT_FILE_SEEK ((unsigned (*)(void *, u32))0x0803d099u)
#define CAT_FILE_CLOSE ((unsigned (*)(void *))0x0803d075u)
#define CACHE_SLOTS 6u
#define N(a) (sizeof(a)/sizeof((a)[0]))
#define RGB(r,g,b) (((r)>>3)<<11 | ((g)>>2)<<5 | ((b)>>3))
#define WEATHER_MS 25000u
#define WEATHER_FADE_MS 1600u
#define CLIP_STEP_MS 60u
#define BIRD_FLIGHT_MS (CAT_CLIP_BIRD_COUNT*CLIP_STEP_MS)
#define SUMMER_LOOP_FRAME ((1200u-CAT_CLIP_SUMMER_START)/CLIP_STEP_MS)

extern u8 __live_bss_start__, __live_bss_end__;
static struct {
    u8 *file;
    struct {
        u8 *bytes;
        u32 page, last;
    } slots[CACHE_SLOTS];
    u16 *surface, *menu_buffer, *bar_buffer;
    u32 object, next_frame, next_open, weather_start, cache_tick;
    u32 drawn_total, backdrop_elapsed, caps_sync_at, menu_started;
    u32 visit, action_at, bird_at, menu_status, bar_status;
    u16 leaf_at[2], outgoing_leaf[2];
    u16 shown_actor, outgoing_actor;
    u16 render_ms, press_ms, press_pixels, press_transfer_ms;
    short body_pose;
    u8 active, suspended, known, battery, charge, mode, clock_started, paw_cached, last_face;
    u8 asset_ready, file_open, asset_error, cache_slots, input_dirty, card_pending;
    u8 backdrop_stage, band_y, clip_paw, last_ear, press_transfer_pending;
    u8 caps_synced, native_caps, menu_seen, menu_active, menu_value, menu_y, menu_clip, menu_rows;
    u8 bar_hidden, bar_ready, bar_y, bar_view, bar_seen;
    u8 scene_seen, worn, outgoing_hat, action_done, bird_pass, bird_on_frame;
} ui;
_Static_assert(2u*(PAW_PIXELS+2u*CARD_PIXELS)<=FRAME_PIXELS,
               "Caches and partial uploads must fit the native indexed surface");
_Static_assert(PAW_PIXELS<=PAW_Y*WIDTH+PAW_X,"Packing the paw rectangle must not overlap its source rows");
_Static_assert(PAW_PIXELS<=FIRST_BAND*WIDTH,"Packing must leave any pending LCD band intact");
static union {
    u8 bytes[2048];
    u32 words[512];
} history_ring;

#define REPORT_QUEUE_SIZE 32u
#define NATIVE_MAILBOX_LENGTH 0x400u
typedef struct {
    u32 arrived;
    u8 keys[CAT_REPORT_SIZE], fn, caps;
} CatReport;
static CatReport reports[REPORT_QUEUE_SIZE];
static volatile u8 report_in, report_out;
static volatile u16 received_reports, replaced_reports;
static volatile u8 controller_caps, bar_request, os_mode; /* 0 unknown, 1 WIN, 2 Mac */
static volatile u16 menu_message; /* Generation and menu value from the UART ISR. */

static u32 clock_ms(void)
{
    return ((u32(*)(void))0x0803a2bbu)();
}

static void receive_reports(void)
{
    for (unsigned i=0;i<REPORT_QUEUE_SIZE;++i) {
        CatReport report;
        u32 saved;
        __asm__ volatile("mrs %0, primask\ncpsid i" : "=r"(saved) :: "memory");
        unsigned tail=report_out;
        int pending=tail!=report_in;
        if (pending) {
            COPY_BYTES(&report,&reports[tail],sizeof report);
            report_out=(u8)((tail+1u)&(REPORT_QUEUE_SIZE-1u));
        }
        __asm__ volatile("msr primask, %0" :: "r"(saved) : "memory");
        if (!pending) return;
        cat_apply_report(report.keys,report.fn,report.caps,report.arrived);
        ui.input_dirty=1;
    }
}

static u32 crc32_update(u32 crc, const u8 *buffer, unsigned count)
{
    /* Reflected CRC-32 (polynomial 0xedb88320). */
    static const u32 table[256]={
        0x00000000u,0x77073096u,0xee0e612cu,0x990951bau,0x076dc419u,0x706af48fu,0xe963a535u,0x9e6495a3u,
        0x0edb8832u,0x79dcb8a4u,0xe0d5e91eu,0x97d2d988u,0x09b64c2bu,0x7eb17cbdu,0xe7b82d07u,0x90bf1d91u,
        0x1db71064u,0x6ab020f2u,0xf3b97148u,0x84be41deu,0x1adad47du,0x6ddde4ebu,0xf4d4b551u,0x83d385c7u,
        0x136c9856u,0x646ba8c0u,0xfd62f97au,0x8a65c9ecu,0x14015c4fu,0x63066cd9u,0xfa0f3d63u,0x8d080df5u,
        0x3b6e20c8u,0x4c69105eu,0xd56041e4u,0xa2677172u,0x3c03e4d1u,0x4b04d447u,0xd20d85fdu,0xa50ab56bu,
        0x35b5a8fau,0x42b2986cu,0xdbbbc9d6u,0xacbcf940u,0x32d86ce3u,0x45df5c75u,0xdcd60dcfu,0xabd13d59u,
        0x26d930acu,0x51de003au,0xc8d75180u,0xbfd06116u,0x21b4f4b5u,0x56b3c423u,0xcfba9599u,0xb8bda50fu,
        0x2802b89eu,0x5f058808u,0xc60cd9b2u,0xb10be924u,0x2f6f7c87u,0x58684c11u,0xc1611dabu,0xb6662d3du,
        0x76dc4190u,0x01db7106u,0x98d220bcu,0xefd5102au,0x71b18589u,0x06b6b51fu,0x9fbfe4a5u,0xe8b8d433u,
        0x7807c9a2u,0x0f00f934u,0x9609a88eu,0xe10e9818u,0x7f6a0dbbu,0x086d3d2du,0x91646c97u,0xe6635c01u,
        0x6b6b51f4u,0x1c6c6162u,0x856530d8u,0xf262004eu,0x6c0695edu,0x1b01a57bu,0x8208f4c1u,0xf50fc457u,
        0x65b0d9c6u,0x12b7e950u,0x8bbeb8eau,0xfcb9887cu,0x62dd1ddfu,0x15da2d49u,0x8cd37cf3u,0xfbd44c65u,
        0x4db26158u,0x3ab551ceu,0xa3bc0074u,0xd4bb30e2u,0x4adfa541u,0x3dd895d7u,0xa4d1c46du,0xd3d6f4fbu,
        0x4369e96au,0x346ed9fcu,0xad678846u,0xda60b8d0u,0x44042d73u,0x33031de5u,0xaa0a4c5fu,0xdd0d7cc9u,
        0x5005713cu,0x270241aau,0xbe0b1010u,0xc90c2086u,0x5768b525u,0x206f85b3u,0xb966d409u,0xce61e49fu,
        0x5edef90eu,0x29d9c998u,0xb0d09822u,0xc7d7a8b4u,0x59b33d17u,0x2eb40d81u,0xb7bd5c3bu,0xc0ba6cadu,
        0xedb88320u,0x9abfb3b6u,0x03b6e20cu,0x74b1d29au,0xead54739u,0x9dd277afu,0x04db2615u,0x73dc1683u,
        0xe3630b12u,0x94643b84u,0x0d6d6a3eu,0x7a6a5aa8u,0xe40ecf0bu,0x9309ff9du,0x0a00ae27u,0x7d079eb1u,
        0xf00f9344u,0x8708a3d2u,0x1e01f268u,0x6906c2feu,0xf762575du,0x806567cbu,0x196c3671u,0x6e6b06e7u,
        0xfed41b76u,0x89d32be0u,0x10da7a5au,0x67dd4accu,0xf9b9df6fu,0x8ebeeff9u,0x17b7be43u,0x60b08ed5u,
        0xd6d6a3e8u,0xa1d1937eu,0x38d8c2c4u,0x4fdff252u,0xd1bb67f1u,0xa6bc5767u,0x3fb506ddu,0x48b2364bu,
        0xd80d2bdau,0xaf0a1b4cu,0x36034af6u,0x41047a60u,0xdf60efc3u,0xa867df55u,0x316e8eefu,0x4669be79u,
        0xcb61b38cu,0xbc66831au,0x256fd2a0u,0x5268e236u,0xcc0c7795u,0xbb0b4703u,0x220216b9u,0x5505262fu,
        0xc5ba3bbeu,0xb2bd0b28u,0x2bb45a92u,0x5cb36a04u,0xc2d7ffa7u,0xb5d0cf31u,0x2cd99e8bu,0x5bdeae1du,
        0x9b64c2b0u,0xec63f226u,0x756aa39cu,0x026d930au,0x9c0906a9u,0xeb0e363fu,0x72076785u,0x05005713u,
        0x95bf4a82u,0xe2b87a14u,0x7bb12baeu,0x0cb61b38u,0x92d28e9bu,0xe5d5be0du,0x7cdcefb7u,0x0bdbdf21u,
        0x86d3d2d4u,0xf1d4e242u,0x68ddb3f8u,0x1fda836eu,0x81be16cdu,0xf6b9265bu,0x6fb077e1u,0x18b74777u,
        0x88085ae6u,0xff0f6a70u,0x66063bcau,0x11010b5cu,0x8f659effu,0xf862ae69u,0x616bffd3u,0x166ccf45u,
        0xa00ae278u,0xd70dd2eeu,0x4e048354u,0x3903b3c2u,0xa7672661u,0xd06016f7u,0x4969474du,0x3e6e77dbu,
        0xaed16a4au,0xd9d65adcu,0x40df0b66u,0x37d83bf0u,0xa9bcae53u,0xdebb9ec5u,0x47b2cf7fu,0x30b5ffe9u,
        0xbdbdf21cu,0xcabac28au,0x53b39330u,0x24b4a3a6u,0xbad03605u,0xcdd70693u,0x54de5729u,0x23d967bfu,
        0xb3667a2eu,0xc4614ab8u,0x5d681b02u,0x2a6f2b94u,0xb40bbe37u,0xc30c8ea1u,0x5a05df1bu,0x2d02ef8du,
    };
    for (unsigned i = 0; i < count; ++i) {
        crc = (crc>>8) ^ table[(crc^buffer[i])&255u];
    }
    return crc;
}

static void unload_assets(void)
{
    ui.asset_ready = 0;
    for (unsigned i=0;i<ui.cache_slots;++i) {
        CAT_FILE_FREE(ui.slots[i].bytes);
        ui.slots[i].bytes=0;
    }
    ui.cache_slots=0;
    if (ui.file) {
        if (ui.file_open) CAT_FILE_CLOSE(ui.file);
        CAT_FILE_FREE(ui.file);
    }
    ui.file=0;
    ui.file_open=0;
}

static unsigned page_size(u32 origin)
{
    u32 left=CAT_ASSET_BYTES-origin;
    return left>CAT_PAGE_BYTES?CAT_PAGE_BYTES:left;
}

static int read_page(u8 *buffer,unsigned length)
{
    unsigned count=0;
    return !CAT_FILE_READ(ui.file,buffer,length,&count) && count==length;
}

static void open_assets(u32 now)
{
    if (ui.asset_ready || (int)(now-ui.next_open) < 0) return;
    ui.next_open = now + 5000u;
    unload_assets();
    ui.asset_error=1;
    ui.file=CAT_FILE_ALLOC(FIL_BYTES);
    if (!ui.file) return;
    for (unsigned i=0;i<FIL_BYTES;++i) ui.file[i]=0;
    unsigned result=CAT_FILE_OPEN(ui.file,"CAT.BIN",1);
    if (result) {ui.asset_error=(u8)(0x10u+result);goto fail;}
    ui.file_open=1;
    if (((u32*)ui.file)[3]!=CAT_ASSET_BYTES) {ui.asset_error=2;goto fail;}
    for (unsigned i=0;i<CACHE_SLOTS;++i) {
        u8 *memory=CAT_FILE_ALLOC(CAT_PAGE_BYTES);
        if (!memory) break;
        ui.slots[i].bytes=memory;
        ui.slots[i].page=0xffffffffu;
        ui.slots[i].last=0;
        ++ui.cache_slots;
    }
    if (!ui.cache_slots) {ui.asset_error=3;goto fail;}
    u32 crc=0xffffffffu;
    for (unsigned offset=0;offset<CAT_ASSET_BYTES;offset+=CAT_PAGE_BYTES) {
        unsigned n=page_size(offset);
        if (!read_page(ui.slots[0].bytes,n)) {ui.asset_error=4;goto fail;}
        crc=crc32_update(crc,ui.slots[0].bytes,n);
    }
    if (~crc!=CAT_ASSET_CRC) {ui.asset_error=5;goto fail;}
    ui.asset_ready=1;
    ui.asset_error=0;
    return;
fail:
    unload_assets();
}

static const u8 *get_asset(u32 offset)
{
    if (!ui.asset_ready) return 0;
    u32 page=offset&~(CAT_PAGE_BYTES-1u);
    unsigned slot=0;
    for (unsigned i=0;i<ui.cache_slots;++i) {
        if (ui.slots[i].page==page) {
            slot=i;
            goto found;
        }
        if (ui.slots[i].last<ui.slots[slot].last) slot=i;
    }
    if (offset>=CAT_ASSET_BYTES || CAT_FILE_SEEK(ui.file,page) ||
        !read_page(ui.slots[slot].bytes,page_size(page))) {
        ui.asset_ready=0;
        ui.asset_error=6;
        return 0;
    }
    ui.slots[slot].page=page;
found:
    ui.slots[slot].last=++ui.cache_tick;
    return ui.slots[slot].bytes+(offset&(CAT_PAGE_BYTES-1u));
}

typedef struct {
    const u8 *next;
    u32 boundary, remaining;
    unsigned embedded;
} AssetReader;

static unsigned next_token(AssetReader *reader)
{
    if (reader->embedded) return *reader->next++;
    if (!reader->remaining) {
        reader->next=get_asset(reader->boundary);
        reader->remaining=CAT_PAGE_BYTES;
        reader->boundary+=CAT_PAGE_BYTES;
    }
    if (!reader->next) return 0;
    --reader->remaining;
    return *reader->next++;
}

static const CatKey *lookup_key(u16 code)
{
    for (unsigned i = 0; i < N(keys); ++i) if (keys[i].code == code) return &keys[i];
    return 0;
}

unsigned cat_side(u16 code)
{
    const CatKey *key = lookup_key(code);
    if (!key) return 2;
    if (key->left && key->right) return cat.last_space_side;
    return key->left ? 0u : 1u;
}

static u16 mix565(u16 bg, u16 fg, unsigned a)
{
    if (a == 16u) return fg;
    unsigned inv = 16u - a;
    return (u16)((((((bg >> 11)*inv + (fg >> 11)*a+8u)>>4)<<11)&0xf800u) |
             (((((bg >> 5 & 63u)*inv + (fg >> 5 & 63u)*a+8u)>>4)<<5)&0x07e0u) |
             ((((bg & 31u)*inv + (fg & 31u)*a+8u)>>4)&31u));
}

static void pixel(u16 *frame, int x, int y, u16 color, unsigned alpha)
{
    if ((unsigned)x >= WIDTH || (unsigned)y >= HEIGHT) return;
    if (ui.clip_paw && (x<PAW_X || y<PAW_Y)) return;
    if (ui.menu_clip) {
        y-=ui.menu_y;
        if ((unsigned)y>=ui.menu_rows) return;
    }
    u16 *p = frame + (unsigned)y*WIDTH + x;
    *p = mix565(*p,color,alpha);
}

static void color_span(u16 *p, unsigned n, u16 color, unsigned a)
{
    if (a==16u) {
        for (unsigned i=0;i<n;++i) p[i]=color;
    } else {
        for (unsigned i=0;i<n;++i) p[i]=mix565(p[i],color,a);
    }
}

static void history_run(unsigned cursor, unsigned n, unsigned value)
{
    const u32 word=value*0x01010101u;
    while (n && (cursor&3u)) {
        history_ring.bytes[cursor++&2047u]=(u8)value;
        --n;
    }
    while (n>=4u) {
        history_ring.words[(cursor>>2)&511u]=word;
        cursor+=4u;
        n-=4u;
    }
    while (n--) history_ring.bytes[cursor++&2047u]=(u8)value;
}

static u32 palette_entry(const u8 *palette, unsigned value)
{
    const u8 *p=palette+3u*value;
    return p[0]|(u32)p[1]<<8|(u32)p[2]<<16;
}

static void paint_sprite(u16 *frame, const CatSprite *art, const u8 *palette,
                         int dx, int dy, int stretch, unsigned alpha, int max_x)
{
    if (!alpha) return;
    unsigned embedded=art->start>>31;
    unsigned remaining_page=CAT_PAGE_BYTES-(art->start&(CAT_PAGE_BYTES-1u));
    AssetReader reader={
        .next=embedded?embedded_stream+(art->start&0x7fffffffu):get_asset(art->start),
        .boundary=art->start+remaining_page,.remaining=remaining_page,.embedded=embedded,
    };
    if (!reader.next) return;
    unsigned cursor = 0, remaining = 0, kind = 0, value = 0, back = 0;
    int left=ui.clip_paw?PAW_X:0, top=ui.clip_paw?PAW_Y:0;
    int scale_x=stretch>>8, scale_y=stretch&255;
    int step=256+scale_x;
    int origin=(art->x+dx)*256+((int)art->x-229)*scale_x+128;
    for (unsigned row = 0; row < art->h; ++row) {
        int yy = art->y + (int)row;
        int repeat_row=0;
        if (scale_y && yy<117) {
            int offset=(117-yy)*scale_y+128;
            repeat_row=(offset>>8)!=((offset-scale_y)>>8);
            yy-=offset>>8;
        }
        yy+=dy;
        int xx=origin;
        int right = max_x<WIDTH ? max_x : WIDTH;
        if (yy<top || yy>=HEIGHT) right=0;
        for (unsigned col = 0; col < art->w;) {
            if (!remaining) {
                unsigned token = next_token(&reader);
                if (token & 0x80u) {
                    kind = 2;
                    remaining = ((token>>4)&7u)+3u;
                    back = 1u + ((token&15u)<<8) + next_token(&reader);
                } else if (token & 0x40u) {
                    kind = 1;
                    remaining = (token&63u)+3u;
                    value = next_token(&reader);
                } else {
                    kind = 0;
                    remaining = token+1u;
                }
                if (!reader.next) return;
            }
            if (kind==1u) {
                unsigned n=art->w-col;
                if (n>remaining) n=remaining;
                history_run(cursor,n,value);
                int x=xx>>8;
                xx+=step*(int)n;
                int end=xx>>8;
                if (x<left) x=left;
                if (end>right) end=right;
                if (value && end>x) {
                    u32 pair=palette_entry(palette,value);
                    unsigned a=((pair&15u)*alpha+7u)/15u;
                    color_span(frame+(unsigned)yy*WIDTH+x,(unsigned)(end-x),(u16)(pair>>4),a);
                    if (repeat_row) color_span(frame+(unsigned)(yy+1)*WIDTH+x,(unsigned)(end-x),(u16)(pair>>4),a);
                }
                cursor+=n;
                col+=n;
                remaining-=n;
            } else {
                unsigned index=kind ? history_ring.bytes[(cursor-back)&2047u] : next_token(&reader);
                if (!reader.next) return;
                history_ring.bytes[cursor++&2047u]=(u8)index;
                --remaining;
                int x=xx>>8;
                xx+=step;
                ++col;
                if (index && x>=left && x<right) {
                    u32 pair=palette_entry(palette,index);
                    unsigned a=((pair&15u)*alpha+7u)/15u;
                    u16 *p=frame+(unsigned)yy*WIDTH+x;
                    *p=mix565(*p,(u16)(pair>>4),a);
                    if (repeat_row) p[WIDTH]=mix565(p[WIDTH],(u16)(pair>>4),a);
                    if ((xx>>8)>x+1 && x+1<right) {
                        p[1]=mix565(p[1],(u16)(pair>>4),a);
                        if (repeat_row) p[WIDTH+1]=mix565(p[WIDTH+1],(u16)(pair>>4),a);
                    }
                }
            }
        }
    }
}

static void sprite(u16 *frame, unsigned id, int dx, int dy, int stretch, unsigned alpha, int max_x)
{
    const CatSprite *art = &sprites[id];
    paint_sprite(frame,art,sprite_palette+3u*art->palette,dx,dy,stretch,alpha,max_x);
}

static void clip_sprite(u16 *frame, unsigned id, int dx, int dy, int stretch, unsigned alpha)
{
    if (!alpha) return;
    CatSprite art;
    const u8 *record=get_asset(CAT_CLIP_TABLE+id*sizeof art);
    if (!record) return;
    COPY_BYTES(&art,record,sizeof art);
    if (!art.palette_bytes) return;
    u8 palette[3*256];
    const u8 *colors=get_asset(art.start-art.palette_bytes);
    if (!colors) return;
    for (unsigned i=0;i<art.palette_bytes;++i) palette[i]=colors[i];
    paint_sprite(frame,&art,palette,dx,dy,stretch,alpha,WIDTH);
}

static void fill(u16 *frame, int x, int y, int w, int h, u16 color, unsigned alpha)
{
    int right=x+w, bottom=y+h;
    if (x<0) x=0;
    if (y<0) y=0;
    if (right>WIDTH) right=WIDTH;
    if (bottom>HEIGHT) bottom=HEIGHT;
    if (right<=x) return;
    if (ui.menu_clip) {
        y-=ui.menu_y;
        bottom-=ui.menu_y;
        if (y<0) y=0;
        if (bottom>ui.menu_rows) bottom=ui.menu_rows;
    }
    for (int row=y;row<bottom;++row)
        color_span(frame+(unsigned)row*WIDTH+x,(unsigned)(right-x),color,alpha);
}

static void rounded(u16 *frame, int x, int y, int w, int h, int radius, u16 color)
{
    for (int row = 0; row < h; ++row) {
        int edge = row < h-row-1 ? row : h-row-1;
        int inset = edge >= radius ? 0 : (radius - edge + 1)/2;
        fill(frame,x+inset,y+row,w-2*inset,1,color,16);
    }
}

static void point_line(u16 *frame, int x, int y, int dx, int dy, unsigned n, u16 color, unsigned a)
{
    for (unsigned i = 0; i <= n; ++i)
        pixel(frame,x+(int)i*dx/(int)n,y+(int)i*dy/(int)n,color,a);
}

static const u16 ink = RGB(33,57,74), cream = RGB(251,252,247), top_ink = RGB(214,243,238);
static const u16 mint = RGB(132,216,183), gold = RGB(255,203,104);
static const u16 box_edge = RGB(84,110,126);

static unsigned to_decimal(char *out, u32 v, unsigned limit)
{
    int capped = v > limit;
    if (capped) v = limit;
    unsigned n = 0;
    do {out[n++] = (char)('0'+v%10u);v/=10u;} while(v);
    for (unsigned i=0; i<n/2; ++i) {char t=out[i];out[i]=out[n-i-1];out[n-i-1]=t;}
    if (capped) out[n++]='+';
    out[n]=0;
    return n;
}

static unsigned length(const char *s)
{
    unsigned n=0;
    while (s[n]) ++n;
    return n;
}

/* Render pixel-font glyphs into an explicitly bounded width. */
static void text(u16 *frame, const char *s, int x, int y, int sx, int height, int max_w, int centered, u16 fg)
{
    int n = (int)length(s);
    if (!n) return;
    int base = n*6-1, span = base*sx;
    if (span > max_w) span = max_w;
    if (centered) x -= span/2;
    int rows[8];
    for(int row=0; row<=7; ++row) rows[row]=(row*height+3)/7;
    for (int col=0; col<span; ++col) {
        int src = col*base/span, g=src/6, bit=src%6;
        if (bit==5) continue;
        for(int row=0; row<7; ++row) {
            if (cache_font[glyph_index((u8)s[g])][row] & (16u>>bit))
                fill(frame,x+col,y+rows[row],1,rows[row+1]-rows[row],fg,16);
        }
    }
}

static const char *history_abbreviation(unsigned key)
{
    switch (key) {
        case 40: return "ENT";
        case 41: return "ESC";
        case 42: return "BS";
        case 43: return "TAB";
        case 44: return "SPC";
        case 57: return "CAP";
        case 73: return "INS";
        case 74: return "HOM";
        case 75: return "PGU";
        case 76: return "DEL";
        case 77: return "END";
        case 78: return "PGD";
        case 224: return "CTL";
        case 225: return "SFT";
        case 226: return "ALT";
        case 227: return "WIN";
        case CAT_FN_KEY: return "FN";
        default: return 0;
    }
}

static void history_text(u16 *frame, const char *label, int center, int y)
{
    /* Three 3x5 glyphs with one-pixel gaps fit the 13-pixel inner keycap. */
    static const u8 font[26][5]={
        ['A'-'A']={2,5,7,5,5}, ['B'-'A']={6,5,6,5,6},
        ['C'-'A']={3,4,4,4,3}, ['D'-'A']={6,5,5,5,6},
        ['E'-'A']={7,4,6,4,7}, ['F'-'A']={7,4,6,4,4},
        ['G'-'A']={3,4,5,5,3}, ['H'-'A']={5,5,7,5,5},
        ['I'-'A']={7,2,2,2,7}, ['L'-'A']={4,4,4,4,7},
        ['M'-'A']={5,7,5,5,5}, ['N'-'A']={5,7,7,7,5},
        ['O'-'A']={2,5,5,5,2}, ['P'-'A']={6,5,6,4,4},
        ['S'-'A']={3,4,2,1,6}, ['T'-'A']={7,2,2,2,2},
        ['U'-'A']={5,5,5,5,7}, ['W'-'A']={5,5,5,7,5},
    };
    int x=center-((int)length(label)*4-1)/2;
    for (const char *c=label;*c;++c,x+=4) {
        const u8 *rows=font[*c-'A'];
        for (int row=0;row<5;++row) {
            for (int col=0;col<3;++col) {
                if (rows[row] & (4u>>col))
                    pixel(frame,x+col,y+1+row,ink,16);
            }
        }
    }
}

static void key_label(u16 *frame, unsigned key, unsigned shift, int center, int y, unsigned large)
{
    if (key >= 228 && key <= 231) key -= 4;
    if (!large) {
        const char *abbreviation=history_abbreviation(key);
        if (abbreviation) {
            history_text(frame,abbreviation,center,y);
            return;
        }
    }
    for (unsigned i=0; i<N(glyphs); ++i) {
        if (glyphs[i].code == key) {
            unsigned id = large ? glyphs[i].large : glyphs[i].small;
            const CatSprite *s = &sprites[id];
            sprite(frame,id,center-s->x-s->w/2,y-s->y,0,16,WIDTH);
            return;
        }
    }
    char label[5] = {0,0,0,0,0};
    if (key >= 4 && key < 30) label[0]=(char)('A'+key-4);
    else if (key >= 30 && key < 40)
        label[0]=shift?"!@#$%^&*()"[key-30]:"1234567890"[key-30];
    else if (key>=45 && key<=56)
        label[0]=shift?"_+{}|~:\"~<>?"[key-45]:"-=[]\\#;'\x60,./"[key-45];
    else if (key >= 58 && key <= 69) {
        label[0]='F';
        (void)to_decimal(label+1,key-57,99);
    } else if (key == CAT_FN_KEY) {label[0]='F';label[1]='n';}
    else if (key) label[0]='?';
    else label[0]='-';
    text(frame,label,center,y,large ? 4 : 1,large ? 28 : 7,large ? 54 : 13,1,ink);
}

static void key_card(u16 *frame, u32 now)
{
    u32 age = cat.has_activity ? now-cat.last_at : 200u;
    unsigned down = age < 130u;
    unsigned depth = age <= 68u ? 5u : age < 126u ? (126u-age)*5u/58u : 0u;
    rounded(frame,19,33+(depth>3 ? depth-3 : 0),61,51,5,box_edge);
    rounded(frame,20,34+(depth>3 ? depth-3 : 0),59,49,5,RGB(166,190,203));
    rounded(frame,19,30+depth,61,51,5,box_edge);
    rounded(frame,20,31+depth,59,49,5,down ? RGB(255,233,173) : cream);
    fill(frame,24,72+depth,51,4,down ? gold : RGB(230,238,240),16);
    key_label(frame,cat.last,cat.last_shift,49,40+depth,1);
}

static void stats(u16 *frame, u32 now)
{
    key_card(frame,now);
    for (unsigned i=0; i<8; ++i) {
        int x=12u+(i*35u)/2u;
        unsigned active = i<cat.history_len;
        unsigned latest = active && i+1==cat.history_len;
        rounded(frame,x,95,15,13,2,RGB(151,179,191));
        rounded(frame,x,94,15,12,2,latest ? RGB(80,137,118) : RGB(122,151,166));
        rounded(frame,x+1,95,13,10,1,latest ? RGB(199,240,220) : active ? cream : RGB(209,229,238));
        if (active) key_label(frame,cat.history[i],cat.shifts[i],x+7,97,0);
    }
    const int stats_dx=-4, stats_dy=4;
    sprite(frame,CAT_STATS_LABELS,stats_dx,stats_dy,0,16,WIDTH);
    char label[8];
    to_decimal(label,cat.streak,9999);
    text(frame,label,40+stats_dx,119+stats_dy,2,14,30,0,cat.streak?RGB(133,68,33):ink);
    to_decimal(label,cat.best,9999);
    text(frame,label,102+stats_dx,119+stats_dy,2,14,34,0,ink);
    sprite(frame,CAT_PAWS_EMPTY,0,0,0,16,WIDTH);
    if (cat.total>=100) {
        int paws = cat.total >= 500 ? 5 : (int)(cat.total/100u);
        sprite(frame,CAT_PAWS_FULL,0,0,0,16,28+(paws-1)*18);
    }
}

static void battery_text(u16 *frame, const char *label)
{
    static const u8 digits[10][9]={
        {14,17,17,17,17,17,17,17,14}, {4,12,4,4,4,4,4,4,14},
        {14,17,1,1,2,4,8,16,31}, {30,1,1,1,14,1,1,1,30},
        {2,6,10,10,18,31,2,2,2}, {31,16,16,16,30,1,1,17,14},
        {14,17,16,16,30,17,17,17,14}, {31,1,1,2,2,4,4,8,8},
        {14,17,17,17,14,17,17,17,14}, {14,17,17,17,15,1,1,17,14},
    };
    static const u8 percent[9]={33,82,84,40,8,10,21,37,66};
    static const u8 dash[9]={0,0,0,0,31,0,0,0,0};
    int x=37+BATTERY_SHIFT;
    for (const char *c=label;*c;++c) {
        const int width=*c=='%' ? 7 : 5;
        const u8 *rows=*c=='%' ? percent : *c=='-' ? dash : digits[*c-'0'];
        for (int y=0;y<9;++y) {
            for (int col=0;col<width;++col) {
                if (rows[y] & (1u<<(width-col-1)))
                    pixel(frame,x+col,5+y,top_ink,16);
            }
        }
        x+=width+1;
    }
}

/* 0 = unknown, 1 = unlocked, 2 = locked. Full reports and live host
 * sync can reflect LED changes between stock key notifications. */
static unsigned caps_status(u32 now)
{
    if (controller_caps) return controller_caps;
    if (cat.bridge) return 1u+cat.caps;
    if (ui.caps_synced && now-ui.caps_sync_at>=CAPS_SYNC_TIMEOUT_MS)
        ui.caps_synced=0;
    return ui.caps_synced ? ui.caps_synced : ui.native_caps;
}

#define MENU_CODE __attribute__((section(".cat_menu.text"),noinline))

enum { MENU_HAN_FULL, MENU_HAN_FOOTER };

static MENU_CODE void han(u16 *frame,const char *label,int x,int y,
                          int centered,int style,u16 color)
{
    static const u32 fn_prefix[]={
        0x1f000,0x10000,0x10784,0x1e444,0x1045f,0x10444,0x10444,
    };
    const int footer=style==MENU_HAN_FOOTER;
    const int advance=footer?15:16;
    const int space=footer?3:4;
    int width=footer?21:0;
    for (const char *c=label;*c;++c) width+=*c==' '?space:advance;
    if (centered) x-=width/2;
    if (footer) {
        for (unsigned row=0;row<N(fn_prefix);++row)
            for (int col=0;col<17;++col)
                if (fn_prefix[row]&(1u<<(16-col)))
                    pixel(frame,x+col,y+4+(int)row,color,16);
        x+=21;
    }
    for (;*label;++label) {
        unsigned c=(u8)*label;
        if (c==' ') { x+=space; continue; }
        const u16 *glyph=menu_glyphs[c-33u];
        for (int row=0;row<14;++row) {
            const u16 bits=glyph[row];
            for (int col=0;col<14;++col)
                if (bits&(1u<<(13-col)))
                    pixel(frame,x+col,y+row,color,16);
        }
        x+=advance;
    }
}

static MENU_CODE unsigned connection_choice(void)
{
    if (!ui.known || ui.mode>4u) return 5;
    if (ui.mode<=1u) return 1u-ui.mode;
    return ui.mode;
}

static MENU_CODE const char *choice_label(unsigned layout,unsigned choice)
{
    static const char *const modes[]={"USB","2.4G","BT 1","BT 2","BT 3","--"};
    return layout?(choice==0?"WIN":choice==1?"MAC":"--"):modes[choice];
}

static MENU_CODE void draw_menu(u16 *frame,unsigned view)
{
    static const char *const names[]={
        ZH_SCREEN,ZH_LIGHT,ZH_EFFECT,ZH_VOLUME,ZH_MEDIA,ZH_LAYOUT,ZH_CONNECTION,
    };
    static const char *const controls[]={
        ZH_SCREEN_KEYS,ZH_LIGHT_KEYS,ZH_EFFECT_KEYS,ZH_VOLUME_KEYS,ZH_MEDIA_KEYS,ZH_SELECT,
    };
    static const char *const results[3][4]={
        {ZH_EFFECT,ZH_EFFECT_NEXT,ZH_EFFECT_PREV,ZH_EFFECT_COLOR},
        {ZH_VOLUME,ZH_VOLUME_UP,ZH_VOLUME_DOWN,ZH_VOLUME_MUTE},
        {ZH_MEDIA,ZH_MEDIA_PREV,ZH_MEDIA_NEXT,ZH_MEDIA_PLAY},
    };
    const unsigned page=view>>4, detail=view&15u;
    const unsigned chooser=page>=MENU_LAYOUT_EDIT;
    const unsigned layout=page==MENU_LAYOUT_EDIT;
    const unsigned edit=chooser || (page>=MENU_SCREEN_EDIT && page<=MENU_MEDIA_EDIT);
    const unsigned row=chooser?5u+!layout:page>=MENU_LAYOUT?5u+(page==MENU_CONNECTION):
                       edit?page-MENU_SCREEN_EDIT:page-MENU_SCREEN;
    const unsigned os=os_mode;
    const unsigned current=layout?(os?os-1u:2u):connection_choice();
    const u16 panel=RGB(23,42,57), edge=RGB(84,126,145), active=RGB(178,226,224);

    rounded(frame,9,23,302,142,9,edge);
    rounded(frame,10,24,300,140,8,panel);
    fill(frame,20,48,280,1,edge,16);
    if (edit) han(frame,names[row],22,30,0,MENU_HAN_FULL,top_ink);
    else text(frame,"MENU",22,32,2,10,64,0,top_ink);

    if (chooser) {
        const unsigned count=layout?2u:5u;
        for (unsigned i=0;i<count;++i) {
            const int y=52+17*(int)i;
            const u16 color=i==detail?panel:top_ink;
            if (i==detail) rounded(frame,20,y,280,16,4,active);
            text(frame,choice_label(layout,i),31,y+3,1,10,64,0,color);
            if (i==current) rounded(frame,278,y+4,8,8,4,i==detail?panel:active);
        }
    } else if (!edit) {
        const unsigned first=row>=5u?row-4u:0u;
        for (unsigned j=0;j<5u;++j) {
            const unsigned i=first+j;
            const int y=52+17*(int)j;
            const u16 color=i==row?panel:top_ink;
            if (i==row) rounded(frame,20,y,280,16,4,active);
            han(frame,names[i],31,y+1,0,MENU_HAN_FULL,color);
            if (i>=5u) text(frame,choice_label(i==5u,i==5u?(os?os-1u:2u):current),
                           254,y+3,1,10,56,1,color);
        }
        if (detail) {
            fill(frame,290,55,2,78,edge,16);
            fill(frame,290,55+first*11u,2,56,top_ink,16);
        }
    } else if (row<=1) {
        const unsigned maximum=row==0?100u:5u;
        const unsigned value=row==0?PANEL_BRIGHTNESS:detail;
        char label[6];
        unsigned n=to_decimal(label,value,maximum);
        if (row==0) { label[n]='%'; label[n+1]=0; }
        text(frame,label,160,67,4,26,112,1,active);
        fill(frame,50,106,220,8,edge,16);
        fill(frame,50,106,(value>maximum?maximum:value)*220u/maximum,8,active,16);
    } else {
        han(frame,results[row-2u][detail&3u],160,82,1,MENU_HAN_FULL,active);
    }

    fill(frame,20,139,280,1,edge,16);
    han(frame,chooser?ZH_CHOICE_KEYS:controls[edit?row:5u],160,145,1,MENU_HAN_FOOTER,top_ink);
}

static void menu_update(unsigned value,u32 now)
{
    const unsigned page=value>>4, action=value&15u;
    ui.menu_started=now;
    ui.menu_active=page!=MENU_CLOSED;
    ui.menu_value=(u8)value;
    ui.menu_y=0;
    ui.input_dirty=1;
    if (page==MENU_SCREEN_EDIT && action) {
        const int brightness=PANEL_BRIGHTNESS;
        int next=action==3u?100:brightness+(action==1u?10:-10);
        if (next<20) next=20;
        if (next>100) next=100;
        if (next!=brightness) SET_PANEL_BRIGHTNESS((unsigned)next);
    }
}

static MENU_CODE void os_badge(u16 *frame)
{
    const unsigned mode=os_mode;
    if (!mode) return;

    rounded(frame,176,2,49,15,3,RGB(56,79,96));
    if (mode==1) {
        text(frame,"WIN",200,5,1,9,45,1,top_ink);
        return;
    }

    /* The shared ASCII font folds lower case. Draw the lower-case letters
     * in Mac explicitly to keep the status label in its usual casing. */
    static const u8 ac[7][2]={{0,0},{0,0},{14,14},{1,16},{15,16},{17,17},{15,14}};
    text(frame,"M",192,5,1,9,5,0,top_ink);
    for (unsigned row=0;row<7u;++row)
        for (unsigned letter=0;letter<2u;++letter)
            for (unsigned col=0;col<5u;++col)
                if (ac[row][letter]&(16u>>col))
                    fill(frame,198+(int)(letter*6u+col),5+(int)(row*9u+3u)/7,1,
                         (int)((row+1u)*9u+3u)/7-(int)(row*9u+3u)/7,top_ink,16);
}

static MENU_CODE void connection_badge(u16 *frame,unsigned mode)
{
    static const u16 icons[][12]={
        {0x000, 0x0f8, 0x306, 0x401, 0x0f8, 0x104, 0x000, 0x070, 0x088, 0x000, 0x020, 0x000}, /* Wi-Fi */
        {0x3fe, 0x489, 0x489, 0x489, 0x401, 0x401, 0x401, 0x3fe, 0x020, 0x020, 0x020, 0x020}, /* Original wired icon */
        {0x020, 0x030, 0x028, 0x124, 0x0a8, 0x070, 0x070, 0x0a8, 0x124, 0x028, 0x030, 0x020}, /* Bluetooth */
    };
    const unsigned icon=mode<2u?mode:2u;
    const int x=icon==0?75:icon==1?78:88;
    for (unsigned row=0;row<N(icons[0]);++row)
        for (unsigned col=0;col<11u;++col)
            if (icons[icon][row]&(1u<<(10u-col)))
                pixel(frame,x+(int)col,4+(int)row,top_ink,16);
    if (icon<2u) text(frame,icon?"USB":"2.4G",x+15,5,1,9,24,0,top_ink);
}

static void status(u16 *frame,u32 now)
{
    rounded(frame,0,0,320,20,0,RGB(35,58,74));
    fill(frame,0,19,320,1,RGB(28,47,61),16);
    rounded(frame,9+BATTERY_SHIFT,4,21,12,2,top_ink);
    rounded(frame,10+BATTERY_SHIFT,5,19,10,1,RGB(35,58,74));
    rounded(frame,30+BATTERY_SHIFT,7,3,6,1,top_ink);
    unsigned battery_fill=ui.battery*17u/100u;
    if (ui.known) fill(frame,11+BATTERY_SHIFT,6,battery_fill,8,ui.battery<=20 ? RGB(255,177,132) : mint,16);
    char label[9];
    if (ui.known) {
        unsigned n=to_decimal(label,ui.battery,100);
        label[n]='%';label[n+1]=0;
    } else {label[0]='-';label[1]='-';label[2]=0;}
    battery_text(frame,label);
    fill(frame,MODE_LEFT_LINE,4,1,12,RGB(103,129,142),16);
    fill(frame,MODE_RIGHT_LINE,4,1,12,RGB(103,129,142),16);
    if (ui.known && ui.mode<=4) connection_badge(frame,ui.mode);
    if (ui.known && ui.charge) {
        static const u8 bolt[]={3,7,14,31,63,14,28,48};
        for (unsigned y=0;y<N(bolt);++y) {
            for (unsigned x=0;x<6;++x) {
                if (bolt[y] & (32u>>x))
                    pixel(frame,16+BATTERY_SHIFT+(int)x,6+(int)y,RGB(255,196,26),16);
            }
        }
    }
    os_badge(frame);
    unsigned caps=caps_status(now);
    const char *caps_label=caps==2 ? "CAPS ON" : caps==1 ? "CAPS OFF" : "CAPS --";
    rounded(frame,247,2,62,15,3,caps==2 ? mint : RGB(56,79,96));
    text(frame,caps_label,278,5,1,9,52,1,caps==2 ? ink : top_ink);
}

/* Weather artwork starts below the bar. Extend the first opaque row
 * over old text or packed paw pixels when the cat's bar is hidden. */
static MENU_CODE void fill_cat_top(u16 *frame)
{
    for (unsigned y=0;y<STATUS_ROWS;++y)
        COPY_BYTES(frame+y*WIDTH,frame+STATUS_ROWS*WIDTH,2u*WIDTH);
}

static void rain(u16 *frame,u32 now,unsigned alpha,unsigned shelter)
{
    for (unsigned i=0;i<42;++i) {
        unsigned x=(8u+i*103u)%WIDTH, y=23u+(i*47u+now/5u)%112u;
        unsigned first=y-(i%3u?5u:8u);
        if (first<20u) first=20u;
        unsigned col=x-CAT_SHADE_X;
        if (shelter && col<N(rain_shade) && y>=rain_shade[col]) y=rain_shade[col]-1u;
        if (first<=y) fill(frame,(int)x,(int)first,1,(int)(y-first+1u),RGB(212,233,240),alpha);
    }
}

static void particles(u16 *frame, unsigned season, u32 now, unsigned alpha)
{
    unsigned step = now/17u;
    if (season==CAT_SUMMER || season==CAT_AUTUMN || season==CAT_DAY || season==CAT_RAIN) return;
    for (unsigned i=0; i<20u; ++i) {
        unsigned phase = (i*97u+13u)%251u;
        int x=(int)((i*127u+phase/7u+(season==CAT_NIGHT?0u:step/4u))%WIDTH);
        int y=25+(int)((i*47u+(season==CAT_NIGHT?0u:step/2u))%108u);
        if (season==CAT_NIGHT) pixel(frame,x,y,RGB(255,241,199),alpha*((phase+step/8)%10+5)/16);
        else if (season==CAT_WINTER) {
            int r=2+(int)(i%3u);
            u16 edge=RGB(100,138,166), snow=RGB(251,255,255);
            fill(frame,x-r,y,2*r+1,2,edge,alpha);
            fill(frame,x,y-r,2,2*r+1,edge,alpha);
            if (r>2) {
                point_line(frame,x-2,y-2,4,4,5,edge,alpha);
                point_line(frame,x-2,y+2,4,-4,5,edge,alpha);
            }
            fill(frame,x-r+1,y,2*r-1,1,snow,alpha);
            fill(frame,x,y-r+1,1,2*r-1,snow,alpha);
        } else {
            u16 petal=RGB(232,146,164);
            unsigned a=alpha*12/16;
            pixel(frame,x,y,petal,a);
            fill(frame,x+1,y,2,2,petal,a);
            pixel(frame,x+3,y+1,petal,a);
        }
    }
}

static unsigned scene_alpha(u32 elapsed)
{
    unsigned phase=elapsed%WEATHER_MS;
    if (elapsed<WEATHER_MS || phase>=WEATHER_FADE_MS) return 16;
    unsigned t=phase*256u/WEATHER_FADE_MS;
    return t*t*(768u-2u*t)>>20;
}

/* Separate the two weather layers so serial handling can run between them. */
static unsigned backdrop(u16 *frame, u32 elapsed, unsigned stage)
{
    unsigned slot=(elapsed/WEATHER_MS)%7u, alpha=scene_alpha(elapsed);
    if (alpha<16) {
        unsigned prior=(slot+6u)%7u;
        if (!stage) {
            sprite(frame,prior,0,0,0,16,WIDTH);
            particles(frame,prior,elapsed,16-alpha);
            return 1;
        }
        sprite(frame,slot,0,0,0,alpha,WIDTH);
        particles(frame,slot,elapsed,alpha);
    } else {
        sprite(frame,slot,0,0,0,16,WIDTH);
        particles(frame,slot,elapsed,16);
    }
    return 2;
}

static unsigned leaf_frame(unsigned i,unsigned age)
{
    unsigned n=age/CLIP_STEP_MS;
    if (n>=CAT_CLIP_AUTUMN1_COUNT) n=CAT_CLIP_AUTUMN1_COUNT-1;
    return 1u+(i?CAT_CLIP_AUTUMN2_BASE:CAT_CLIP_AUTUMN1_BASE)+n;
}

/* Input has already been applied to CatGame. Only independent scenery can
 * advance once a paw is active. Phase is independent of typing. */
static unsigned weather_actor(u32 now,u32 elapsed)
{
    u32 visit=elapsed/WEATHER_MS;
    unsigned slot=visit%7u, phase=elapsed%WEATHER_MS;
    if (!ui.scene_seen || visit!=ui.visit) {
        unsigned adjacent=ui.scene_seen && visit==ui.visit+1u;
        ui.outgoing_hat=adjacent && ui.worn;
        ui.outgoing_actor=adjacent && (slot==CAT_AUTUMN || slot==CAT_NIGHT || slot==CAT_SPRING) ?
            ui.shown_actor : 0;
        for (unsigned i=0;i<2;++i) {
            ui.outgoing_leaf[i]=adjacent && ui.leaf_at[i] ?
                (u16)(WEATHER_MS-ui.leaf_at[i]) : 0;
            ui.leaf_at[i]=0;
        }
        ui.scene_seen=1;
        ui.visit=visit;
        ui.worn=ui.action_done=0;
        ui.action_at=ui.bird_at=0;
        ui.bird_pass=0;
    }
    if (cat.paws[0].active || cat.paws[1].active || now-cat.activity_at<CAT_IDLE_FIRST_MS) {
        ui.action_at=0;
        ui.action_done=0;
        ui.outgoing_actor=0;
        return 0;
    }
    if (visit && phase<WEATHER_FADE_MS) {
        if (!ui.outgoing_actor) return 0;
        if (phase<120u) return ui.outgoing_actor;
        /* Put away the fan or umbrella, or wake up during the dissolve. */
        unsigned base=slot==CAT_AUTUMN?CAT_CLIP_SUMMER_BASE:
                      slot==CAT_NIGHT?CAT_CLIP_RAIN_BASE:CAT_CLIP_NIGHT_BASE;
        unsigned last=slot==CAT_SPRING?22u:11u;
        unsigned step=(phase-120u)/CLIP_STEP_MS;
        return step<=last?1u+base+last-step:0;
    }
    if (slot==CAT_AUTUMN) {
        for (unsigned i=0;i<2;++i) {
            if (!ui.leaf_at[i] && phase>=(i?14000u:3000u) &&
                (!i || (ui.leaf_at[0] && phase-ui.leaf_at[0]>=2880u)))
                ui.leaf_at[i]=(u16)phase;
        }
        return 0;
    }
    if (slot==CAT_SPRING) {
        static const u16 launch_at[]={3000u,10000u,17000u};
        if (ui.action_at && now-ui.action_at >= CAT_CLIP_SPRING_START+CAT_CLIP_SPRING_COUNT*CLIP_STEP_MS)
            ui.action_at=0;
        if (!ui.action_at) {
            if (ui.bird_pass>=N(launch_at) || phase<launch_at[ui.bird_pass] ||
                phase>WEATHER_MS-BIRD_FLIGHT_MS ||
                (ui.bird_pass && now-ui.bird_at<CAT_CLIP_BIRD_START+BIRD_FLIGHT_MS)) return 0;
            ui.bird_at=ui.action_at=now-CAT_CLIP_BIRD_START;
            ++ui.bird_pass;
        }
    }
    if (ui.action_done || (slot==CAT_WINTER && ui.worn && !ui.action_at)) return 0;
    if (!ui.action_at) ui.action_at=now;
    u32 age=now-ui.action_at;
    static const struct {u16 base, start, count, loop;} clips[]={
        {CAT_CLIP_SPRING_BASE,CAT_CLIP_SPRING_START,CAT_CLIP_SPRING_COUNT,0},
        {CAT_CLIP_SUMMER_BASE,CAT_CLIP_SUMMER_START,CAT_CLIP_SUMMER_COUNT,SUMMER_LOOP_FRAME},
        {0,0,0,0},
        {CAT_CLIP_WINTER_BASE,CAT_CLIP_WINTER_START,CAT_CLIP_WINTER_COUNT,0},
        {CAT_CLIP_DAY_BASE,CAT_CLIP_DAY_START,CAT_CLIP_DAY_COUNT,0},
        {CAT_CLIP_RAIN_BASE,CAT_CLIP_RAIN_START,CAT_CLIP_RAIN_COUNT,11u},
        {CAT_CLIP_NIGHT_BASE,CAT_CLIP_NIGHT_START,CAT_CLIP_NIGHT_COUNT,22u},
    };
    unsigned start=clips[slot].start, count=clips[slot].count;
    if (slot==CAT_WINTER && age>=2160u) ui.worn=1;
    if (age<start) return 0;
    unsigned n=(age-start)/CLIP_STEP_MS;
    if (n>=count) {
        unsigned loop=clips[slot].loop;
        if (loop) {
            n=loop+(n-loop)%(count-loop);
        } else {
            ui.action_at=0;
            ui.action_done=1;
            return 0;
        }
    }
    return 1u+clips[slot].base+n;
}

static unsigned eased(unsigned fraction)
{
    return (fraction*fraction*(768u-2u*fraction)+32768u)>>16;
}

/* A positive pose is a digit-row lean. A negative pose is an idle stretch. */
static int body_pose(u32 now)
{
    u32 age=now-cat.last_at;
    if (cat.last>=30 && cat.last<=39 && age<270u) {
        if (age<72u) return (int)eased(age*256u/72u);
        if (age<=112u) return 256;
        return (int)eased((270u-age)*256u/158u);
    }
    if (cat.paws[0].active || cat.paws[1].active) return 0;
    u32 phase=(now-cat.activity_at)%8400u;
    if (phase<6500u) return 0;
    phase-=6500u;
    unsigned strength=eased((phase<=950u?phase:1900u-phase)*256u/950u);
    return -(int)((strength*10u+128u)>>8);
}

static void copy_rect(u16 *row,u16 *packed,unsigned width,unsigned height,unsigned restore)
{
    for (unsigned y=0;y<height;++y) {
        if (restore) COPY_BYTES(row,packed,2u*width);
        else COPY_BYTES(packed,row,2u*width);
        row+=WIDTH;
        packed+=width;
    }
}

static u16 *card_transfer(void)
{
    return ui.surface+FRAME_PIXELS+PAW_PIXELS+CARD_PIXELS;
}

static int paws_fit(void)
{
    for (unsigned i=0;i<2;++i) {
        if (!cat.paws[i].active) continue;
        const CatKey *k=lookup_key(cat.paws[i].code);
        if (!k) continue;
        unsigned pose=i?k->right:k->left;
        if ((pose && sprites[pose-1].x<PAW_X) || sprites[k->cap].x<PAW_X) return 0;
    }
    return 1;
}

static void cat_scene(u16 *frame,u32 now,int pose,int quick,int shake,unsigned hat_alpha)
{
    const CatKey *key[2] = {lookup_key(cat.paws[0].code),lookup_key(cat.paws[1].code)};
    unsigned pressed[2] = {cat.paws[0].active&&key[0],cat.paws[1].active&&key[1]};
    unsigned backspace = pressed[1] && cat.paws[1].code==42 && (cat.paws[1].held || (int)(now-cat.paws[1].released)<0);
    int dx=backspace ? -9 : shake;
    int dy=0, stretch=-pose;
    if (pose>0) {
        const CatKey *digit=lookup_key(cat.last);
        int reach_x=(pose*4+128)>>8;
        dx=digit && digit->x>217 ? reach_x : -reach_x;
        dy=(pose*7+128)>>8;
        stretch=(((pose*11+128)>>8)<<8)|((pose*9+128)>>8);
    }
    if (!quick) {
        sprite(frame,cat.ear&&now-cat.ear_at<145?CAT_BODY_EAR:CAT_BODY,dx,dy,stretch,16,WIDTH);
        if (pose>0) for (unsigned i=0;i<2;++i) {
            unsigned other=i^1u;
            if (!pressed[i] && !(pressed[other] && (other?key[other]->hide_right:key[other]->hide_left)))
                sprite(frame,i?CAT_REST_RIGHT:CAT_REST_LEFT,dx,dy,stretch,16,WIDTH);
        }
        sprite(frame,CAT_DESK,0,0,0,16,WIDTH);
        if (ui.paw_cached) {
            copy_rect(frame+PAW_Y*WIDTH+PAW_X,frame+FRAME_PIXELS,PAW_W,PAW_H,0);
            copy_rect(frame+CARD_Y*WIDTH+CARD_X,frame+FRAME_PIXELS+PAW_PIXELS,CARD_W,CARD_H,0);
        }
    }
    for (unsigned i=0;i<2;++i) {
        if (pressed[i]) {
            CatPaw *p=&cat.paws[i];
            unsigned age=p->held||p->pending||(int)(now-p->released)<0?0u:now-p->released;
            sprite(frame,key[i]->cap,0,0,0,age>=CAT_REBOUND_MS?0:(CAT_REBOUND_MS-age)*16u/CAT_REBOUND_MS,WIDTH);
        }
    }
    if (cat.paws[0].held || cat.paws[1].held || pressed[0] || pressed[1])
        sprite(frame,CAT_TAP_MOUTH,dx,dy,stretch,16,WIDTH);
    if (cat.has_activity && cat.speed>=60 && now-cat.last_at<280u) {
        const CatKey *last=lookup_key(cat.last);
        if (last) {
            int off=last->x>267?-1:1;
            unsigned a=(280u-(now-cat.last_at))*16u/280u;
            for (int i=0;i<3;++i)
                point_line(frame,last->x+off*(5+i*3),last->y-5-i*2,off*(4+i),-8,8,gold,a);
        }
    }
    for (unsigned i=0;i<2;++i) {
        if (!pressed[i]) {
            unsigned other=i^1u;
            if (pose>0 || (pressed[other] && (other?key[other]->hide_right:key[other]->hide_left))) continue;
            sprite(frame,i?CAT_REST_RIGHT:CAT_REST_LEFT,dx,dy,stretch,16,WIDTH);
            continue;
        }
        CatPaw *p=&cat.paws[i];
        unsigned age=p->held||p->pending||(int)(now-p->released)<0?0u:now-p->released;
        unsigned paw_sprite=i?key[i]->right:key[i]->left;
        int lifting=!p->held&&!p->pending&&(int)(now-p->released)>=0;
        int rise=p->rebound_first==1u?-4:lifting?-2-(int)(age*10u/CAT_REBOUND_MS):0;
        u32 approach=now-p->stamp;
        if (!lifting && p->code>=30 && p->code<=39 && approach<72u)
            rise-=(int)((72u-approach)*7u/72u);
        if (paw_sprite&&age<CAT_REBOUND_MS)
            sprite(frame,paw_sprite-1,0,rise,0,
                   16u-age*16u/CAT_REBOUND_MS,WIDTH);
        if (age>32u && pose<=0) sprite(frame,i?CAT_REST_RIGHT:CAT_REST_LEFT,dx,dy,stretch,
                            (age-32u)*16u/(CAT_REBOUND_MS-32u),WIDTH);
    }
    if (cat.face) {
        static const u8 art[]={CAT_BLUSH,CAT_SWEAT,CAT_GLASSES};
        sprite(frame,art[cat.face-1],dx,dy,stretch,16,WIDTH);
    } else if (cat.blink) {
        sprite(frame,CAT_SLEEPING,dx,dy,stretch,16,WIDTH);
    } else if (cat.wink) {
        u32 age=now-cat.wink_at;
        sprite(frame,CAT_WINK_EYE,dx,dy,stretch,16,WIDTH);
        u32 progress=age*256u/CAT_HEART_MS;
        int rise=(int)((progress*(512u-progress)*22u+32768u)>>16);
        unsigned alpha=age<96u ? age/6u : age<640u ? 16u : (CAT_HEART_MS-age+31u)/32u;
        sprite(frame,CAT_HEART,dx,dy-rise,stretch,alpha,WIDTH);
    }
    if (cat.total>=500) sprite(frame,CAT_CROWN,dx,dy,stretch,16,WIDTH);
    if (!quick) clip_sprite(frame,CAT_CLIP_HAT_BASE,dx,dy,stretch,hat_alpha);
    if (cat.star) {
        unsigned age=now-cat.star_at;
        sprite(frame,CAT_STAR,0,-(int)(age*10u/1600u),0,(1600u-age)*16u/1600u,WIDTH);
    }
}

/* Factory 0.02 sets this byte after opening TMP.IMG and clears it on
 * END/ABORT. It is independent of the workbench's explicit CAT pause. */
#define STOCK_UPLOADING R8(0x20000c10u)
#define STOCK_GIF_SLOT R8(0x2003edb2u)
#define STOCK_TRANSITION R8(0x2003edb3u)
#define STOCK_PENDING_SLOT R8(0x2003edb7u)
#define STOCK_S1_SLOT 2u
/* Native slots 0/1 are system pages, 2..5 are S1..S4 (GIF or RGB565).
 * The marker and the menu are separate views even on the same slot. */
enum { BAR_CAT=6, BAR_MENU, BAR_PAUSED };
#define STOCK_GIF_OBJECT R32(0x2003ede8u)
#define STOCK_GIF_PIXELS 0x166cu
#define VIDEO_RAM_END 0x2005f000u

/* The native GIF loader copies the global RGB palette to object + 0x340,
 * away from the RGB565 surface we repaint. Match the original S1 marker
 * colors in that immutable table instead of reading overwritten pixels. */
static u32 current_cat_object(void)
{
    if (STOCK_GIF_SLOT!=STOCK_S1_SLOT ||
        R16(0x2003edbau)!=WIDTH || R16(0x2003edbcu)!=HEIGHT ||
        R16(0x2003edbeu) || R16(0x2003edc0u)) return 0;
    u32 obj=STOCK_GIF_OBJECT;
    if ((obj&3u) || obj<0x20000000u ||
        obj>VIDEO_RAM_END-STOCK_GIF_PIXELS-3u*WIDTH*HEIGHT) return 0;
    if (R32(obj+0x658u)!=obj+STOCK_GIF_PIXELS ||
        R32(obj+0x65cu)!=obj+STOCK_GIF_PIXELS+2u*WIDTH*HEIGHT ||
        R32(obj+0x33cu)!=256u) return 0;
    static const u8 signature[]={255,0,255, 0,255,0, 255,255,0, 0,0,255};
    for (unsigned i=0;i<N(signature);++i) {
        if (R8(obj+0x340u+3u*250u+i)!=signature[i]) return 0;
    }
    return obj;
}

static int surface_matches(void)
{
    return !ui.suspended && ui.active && ui.object &&
           ui.object==current_cat_object();
}

static void original_draw(u16 x,u16 y,u16 w,u16 h,const u8 *p)
{
    ((void(*)(u16,u16,u16,u16,const u8*))0x0805d6f3)(x,y,w,h,p);
}

static u16 elapsed_ms(u32 now, u32 then)
{
    u32 age=now-then;
    return (u16)(age>65534u ? 65534u : age);
}

static void paint(u32 now)
{
    u16 *frame=ui.surface;
    open_assets(now);
    int quick=0;
    unsigned staged=ui.backdrop_stage==2 && !ui.input_dirty;
    if (ui.asset_ready) {
        cat_update(now);
        u32 elapsed=now-ui.weather_start;
        unsigned visit=elapsed/WEATHER_MS, slot=visit%7u, phase=elapsed%WEATHER_MS;
        int same_scene=ui.scene_seen && ui.visit==visit;
        unsigned actor=weather_actor(now,elapsed), alpha=scene_alpha(elapsed);
        ui.shown_actor=(u16)actor;
        unsigned bird=0;
        if (ui.bird_pass) {
            static const u16 bases[]={CAT_CLIP_BIRD_BASE,CAT_CLIP_BIRD2_BASE,CAT_CLIP_BIRD3_BASE};
            unsigned step=(now-ui.bird_at-CAT_CLIP_BIRD_START)/CLIP_STEP_MS;
            if (step<CAT_CLIP_BIRD_COUNT) bird=1u+bases[ui.bird_pass-1]+step;
        }
        /* The old wingtip can straddle the LCD band edge. Present the whole
         * flight frame together, including the first frame that clears it. */
        int flight_update=bird || ui.bird_on_frame;
        if (flight_update) staged=0;
        unsigned hat_alpha=ui.worn?16u:ui.outgoing_hat?16u-alpha:0;
        unsigned leaf[2]={0,0};
        int shake=0;
        for (unsigned i=0;i<2;++i) {
            if (!ui.leaf_at[i]) continue;
            unsigned age=phase-ui.leaf_at[i];
            leaf[i]=leaf_frame(i,age);
            if (age>=1530u && age<1970u && now-cat.activity_at>=CAT_IDLE_FIRST_MS) {
                static const signed char shake_steps[]={0,2,2,-3,-3,3,3,-2,-2,0};
                shake=shake_steps[(age-1530u)/44u];
            }
        }
        int pose=shake?0:body_pose(now);
        unsigned ear=cat.ear && now-cat.ear_at<145u;
        int usable=!flight_update && !actor && !shake && paws_fit()&&!cat.wink&&!cat.blink;
        quick=ui.input_dirty && same_scene && !pose && !ui.body_pose &&
              ui.paw_cached && usable && cat.face==ui.last_face && ear==ui.last_ear &&
              (ui.drawn_total==cat.total || lookup_key(cat.last)) &&
              (int)(now-ui.next_frame)<48;
        if (quick) copy_rect(frame+PAW_Y*WIDTH+PAW_X,frame+FRAME_PIXELS,PAW_W,PAW_H,1);
        else {
            if (ui.backdrop_stage!=2) {
                u32 backdrop_time=ui.backdrop_stage?ui.backdrop_elapsed:elapsed;
                if (backdrop(frame,backdrop_time,ui.backdrop_stage)==1) backdrop(frame,backdrop_time,1);
            }
            ui.paw_cached=usable;
            ui.last_face=cat.face;
            ui.last_ear=(u8)ear;
            if (slot==CAT_RAIN) rain(frame,elapsed,alpha,actor>CAT_CLIP_RAIN_BASE+11u);
            if (slot==CAT_NIGHT && alpha<16)
                rain(frame,elapsed,16-alpha,actor>CAT_CLIP_RAIN_BASE+11u);
            if (bird) clip_sprite(frame,bird-1,0,0,0,alpha);
            ui.bird_on_frame=!!bird;
        }
        ui.clip_paw=(u8)quick;
        ui.body_pose=(short)pose;
        if (actor) {
            sprite(frame,CAT_DESK,0,0,0,16,WIDTH);
            clip_sprite(frame,actor-1,0,0,0,16);
        } else cat_scene(frame,now,pose,quick,shake,hat_alpha);
        for (unsigned i=0;i<2;++i) {
            if (leaf[i]) clip_sprite(frame,leaf[i]-1,0,0,0,alpha);
            if (ui.outgoing_leaf[i])
                clip_sprite(frame,leaf_frame(i,ui.outgoing_leaf[i]+phase)-1,0,0,0,16-alpha);
        }
        ui.clip_paw=0;
        if (!quick) {
            stats(frame,now);
            if (!ui.bar_hidden) status(frame,now);
            else fill_cat_top(frame);
        }
    }
    ui.backdrop_stage=0;
    if (ui.asset_ready) {
        ui.input_dirty=(u8)cat_after_frame(now);
        if (quick) {
            if (ui.drawn_total!=cat.total) {
                u16 *row=frame+CARD_Y*WIDTH+CARD_X;
                copy_rect(row,frame+FRAME_PIXELS+PAW_PIXELS,CARD_W,CARD_H,1);
                key_card(frame,now);
                copy_rect(row,card_transfer(),CARD_W,CARD_H,0);
                ui.card_pending=1;
            }
            /* Pack lower-right rows at the start of the RGB surface. This
             * stays below the first source row and the cached base. */
            copy_rect(frame+PAW_Y*WIDTH+PAW_X,frame,PAW_W,PAW_H,0);
            original_draw(PAW_X,PAW_Y,PAW_W,PAW_H,(const u8*)frame);
        } else {
            ui.card_pending=0;
            ui.band_y=staged?FIRST_BAND:0;
            original_draw(0,0,WIDTH,staged?FIRST_BAND:HEIGHT,(const u8*)frame);
            ui.next_frame=now+(cat.wink||cat.blink||ui.body_pose ? 24u : 32u);
        }
        u32 submitted=clock_ms();
        ui.render_ms=elapsed_ms(submitted,now);
        if (ui.drawn_total!=cat.total) {
            ui.drawn_total=cat.total;
            ui.press_ms=elapsed_ms(submitted,cat.last_at);
            ui.press_pixels=quick?PAW_PIXELS:FRAME_PIXELS;
            ui.press_transfer_pending=1;
            ui.press_transfer_ms=65535u;
        }
    } else {
        ui.paw_cached=0;
        ui.card_pending=0;
        ui.band_y=0;
        ui.next_frame=ui.next_open;
    }
}

int rainy_hook_start(void)
{
    volatile u8 *mem=&__live_bss_start__;
    while(mem<&__live_bss_end__) *mem++=0;
    cat_init(0);
    return ((int(*)(void))0x0807a601u)();
}

static MENU_CODE unsigned clip_bar(u16 y,u16 height)
{
    /* The loader draws the first frame before it commits the new slot. */
    if (!ui.bar_ready || ui.bar_hidden || ui.suspended || y>=STATUS_ROWS ||
        STOCK_TRANSITION==1u || ui.bar_view!=STOCK_GIF_SLOT) return 0;
    const unsigned overlap=STATUS_ROWS-y;
    return overlap<height?overlap:height;
}

void rainy_hook_cached_draw(u16 x,u16 y,u16 width,u16 height,const u8 *pixels)
{
    const unsigned rows=clip_bar(y,height);
    if (rows<height)
        original_draw(x,(u16)(y+rows),width,(u16)(height-rows),pixels+2u*width*rows);
}

void rainy_hook_lvgl_draw(u16 x,u16 y,u16 width,u16 height,const u8 *pixels)
{
    const unsigned rows=clip_bar(y,height);
    if (rows<height) {
        ((void(*)(u16,u16,u16,u16,const u8*))0x0805d68bu)
            (x,(u16)(y+rows),width,(u16)(height-rows),pixels+2u*width*rows);
    } else {
        /* A clipped LVGL flush still needs its completion callback. */
        while (LCD_BUSY) {}
        ((void(*)(void *))0x0802a85fu)(*(void **)0x20001c68u);
    }
}

static MENU_CODE u32 status_key(u32 now)
{
    return ((unsigned)os_mode<<26)|(caps_status(now)<<24)|((unsigned)STOCK_GIF_SLOT<<20)|
           ((unsigned)ui.mode<<16)|((unsigned)STOCK_TRANSITION<<12)|
           ((unsigned)ui.known<<10)|((unsigned)ui.charge<<9)|((unsigned)ui.bar_hidden<<8)|ui.battery;
}

static MENU_CODE void bar_release(void)
{
    if (!ui.bar_buffer) return;
    CAT_FILE_FREE(ui.bar_buffer);
    ui.bar_buffer=0;
}

static MENU_CODE unsigned bar_update(u32 cat_object)
{
    const u8 view=ui.suspended?BAR_PAUSED:ui.menu_active?BAR_MENU:
                  cat_object?BAR_CAT:STOCK_GIF_SLOT;
    const u8 request=bar_request;
    const u8 before=ui.bar_hidden;
    /* OP_BAR carries the controller's persistent toggle bit. Use changes
     * relative to this view so a wake replay cannot reverse the default. */
    if (view!=ui.bar_view) {
        ui.bar_view=view;
        ui.bar_hidden=view>=STOCK_S1_SLOT && view<BAR_CAT;
    } else if (request!=ui.bar_seen) {
        ui.bar_hidden^=1u;
    }
    ui.bar_seen=request;
    return before!=ui.bar_hidden;
}

/* Native content omits the 20 covered rows. Render the status strip only
 * when the status or slot changes, so GIF playback incurs no extra transfers. */
static MENU_CODE unsigned bar_paint(u32 now)
{
    if (ui.bar_hidden || ui.suspended) {
        bar_release();
        ui.bar_ready=0;
        return 0;
    }
    u32 key=status_key(now);
    if (key!=ui.bar_status || (!ui.bar_ready && !ui.bar_buffer)) {
        ui.bar_status=key;
        ui.bar_y=0;
    }
    if (ui.bar_y>=STATUS_ROWS) {
        bar_release();
        return 0;
    }
    if (!ui.bar_buffer) {
        ui.bar_buffer=CAT_FILE_ALLOC(2u*WIDTH*STATUS_BAND_ROWS);
        if (!ui.bar_buffer) { ui.bar_ready=0; return 0; }
    }
    unsigned y=ui.bar_y;
    ui.clip_paw=0;
    ui.menu_clip=1;
    ui.menu_y=(u8)y;
    ui.menu_rows=STATUS_BAND_ROWS;
    status(ui.bar_buffer,now);
    ui.menu_clip=0;
    original_draw(0,(u16)y,WIDTH,STATUS_BAND_ROWS,(const u8*)ui.bar_buffer);
    ui.bar_y=(u8)(y+STATUS_BAND_ROWS);
    if (ui.bar_y>=STATUS_ROWS) ui.bar_ready=1;
    return 1;
}

/* The menu owns its LCD transfers and leaves the GIF decoder surface intact.
 * Allocate a small band even while the native full-sized GIF is loaded. */
static MENU_CODE void menu_service(u32 now)
{
    const u16 message=menu_message;
    const u8 generation=(u8)(message>>8);
    if (ui.suspended) {
        ui.menu_seen=generation;
        ui.menu_active=0;
        ui.menu_value=0;
    } else if (generation!=ui.menu_seen) {
        ui.menu_seen=generation;
        menu_update(message&255u,now);
    } else if (ui.menu_active && now-ui.menu_started>=MENU_IDLE_MS) {
        menu_update(0,now);
    }
}

static MENU_CODE void menu_paint(u32 now)
{
    const u32 current=status_key(now);
    if (ui.menu_status!=current) {
        ui.menu_status=current;
        ui.menu_y=0;
    }
    if (ui.menu_y>=HEIGHT) return;
    if (!ui.menu_buffer) {
        ui.menu_rows=MENU_BAND_ROWS;
        ui.menu_buffer=CAT_FILE_ALLOC(2u*WIDTH*ui.menu_rows);
        if (!ui.menu_buffer) {
            ui.menu_rows=4;
            ui.menu_buffer=CAT_FILE_ALLOC(2u*WIDTH*ui.menu_rows);
            if (!ui.menu_buffer) { menu_update(0,now); return; }
        }
    }
    const unsigned y=ui.menu_y;
    const unsigned rows=HEIGHT-y<ui.menu_rows?HEIGHT-y:ui.menu_rows;
    ui.clip_paw=0;
    ui.menu_clip=1;
    color_span(ui.menu_buffer,WIDTH*rows,RGB(17,31,43),16);
    if (y<STATUS_ROWS && !ui.bar_hidden) status(ui.menu_buffer,now);
    draw_menu(ui.menu_buffer,ui.menu_value);
    ui.menu_clip=0;
    original_draw(0,(u16)y,WIDTH,(u16)rows,(const u8*)ui.menu_buffer);
    ui.menu_y=(u8)(y+rows);
}

/* Restore the current native frame even when a one-frame GIF or image has
 * stopped scheduling redraws. With a pending slot change the native worker
 * supplies the replacement frame. */
static MENU_CODE unsigned restore_content(u32 cat_object)
{
    ui.card_pending=ui.band_y=ui.backdrop_stage=0;
    ui.paw_cached=0;
    ui.input_dirty=1;
    if (cat_object || ui.suspended || STOCK_TRANSITION==1u) return 0;
    const u32 obj=STOCK_GIF_OBJECT;
    if (!obj) {
        /* Native clock and other UI slots are LVGL screens. Request a
         * redraw of the active screen after uncovering it. */
        void *display=((void *(*)(void))0x0802a7f1u)();
        void *screen=display?*(void **)((u8*)display+0x10u):0;
        if (screen) ((void(*)(void *))0x080305c3u)(screen);
        return 0;
    }
    const u32 pixels=R32(obj+0x658u);
    const u16 width=R16(0x2003edbau),height=R16(0x2003edbcu);
    const u16 x=R16(0x2003edbeu),y=R16(0x2003edc0u);
    if (!pixels || !width || !height || (unsigned)x+width>WIDTH || (unsigned)y+height>HEIGHT)
        return 0;
    rainy_hook_cached_draw(x,y,width,height,(const u8*)pixels);
    return 1;
}

void rainy_hook_gui(void)
{
    if (STOCK_UPLOADING || (!ui.menu_active && !ui.menu_buffer && !surface_matches()))
        ((void(*)(void))0x0802dca9u)();
}

void rainy_hook_image(void)
{
    receive_reports();
    if (LCD_BUSY || STOCK_UPLOADING) return;
    const u32 now=clock_ms();
    menu_service(now);
    const u32 obj=ui.suspended ? 0 : current_cat_object();
    /* Give the native transition worker the cache before it opens a slot. */
    const int leaving=obj && STOCK_TRANSITION==1u && STOCK_PENDING_SLOT!=STOCK_S1_SLOT;
    const unsigned changed=bar_update(leaving?0:obj);
    if (changed) {
        ui.bar_ready=0;
        ui.bar_y=0;
        bar_release();
    }
    if (ui.menu_active) {
        bar_release();
        if ((!obj || leaving) && ui.file) unload_assets();
        menu_paint(now);
        return;
    }
    if (ui.menu_buffer || changed) {
        if (ui.menu_buffer) {
            CAT_FILE_FREE(ui.menu_buffer);
            ui.menu_buffer=0;
        }
        ui.menu_status=0;
        ui.bar_ready=0;
        ui.bar_y=0;
        if (restore_content(obj)) return;
    }
    if (ui.press_transfer_pending) {
        ui.press_transfer_ms=(u16)LCD_TRANSFER_MS;
        ui.press_transfer_pending=0;
    }
    if (!obj || leaving) {
        ui.active=0;
        ui.card_pending=0;
        ui.backdrop_stage=0;
        ui.band_y=0;
        ui.object=0;
        ui.surface=0;
        unload_assets();
        if (bar_paint(now)) return;
        if (!ui.suspended && !leaving) ((void(*)(void))0x0805b245u)();
        return;
    }
    bar_release();
    ui.bar_ready=0;
    if (!ui.active || ui.object!=obj) {
        ui.active=1;
        ui.object=obj;
        ui.surface=(u16*)(obj+STOCK_GIF_PIXELS);
        ui.next_frame=now;
        ui.next_open=now;
        ui.paw_cached=0;
        ui.card_pending=0;
        ui.backdrop_stage=0;
        ui.band_y=0;
        ui.drawn_total=cat.total;
        ui.press_ms=65535u;
        if (!ui.clock_started) {
            ui.clock_started=1;
            ui.weather_start=now;
        }
    }
    /* A marked S1 is a single static GIF. Only the custom renderer owns
     * its surface, so the stock GIF decoder never overwrites these frames. */
    if (ui.input_dirty && ui.asset_ready) {
        paint(now);
    } else if (ui.card_pending) {
        ui.card_pending=0;
        original_draw(CARD_X,CARD_Y,CARD_W,CARD_H,(const u8*)card_transfer());
    } else if (ui.band_y) {
        unsigned y=ui.band_y;
        ui.band_y=y+NEXT_BAND<HEIGHT?(u8)(y+NEXT_BAND):0;
        original_draw(0,(u16)y,WIDTH,NEXT_BAND,(const u8*)(ui.surface+y*WIDTH));
    } else if ((int)(now-ui.next_frame)>=0) {
        if (ui.asset_ready && ui.backdrop_stage<2) {
            if (!ui.backdrop_stage) ui.backdrop_elapsed=now-ui.weather_start;
            ui.backdrop_stage=(u8)backdrop(ui.surface,ui.backdrop_elapsed,ui.backdrop_stage);
        } else {
            paint(now);
        }
    }
}

void rainy_hook_native_key(int key,unsigned raw5,unsigned raw6)
{
    /* Stock controller 0.71, BE 15. The controller extracts HID LED bit 1
     * before XORing it with Shift. Byte 6 carries that Shift boolean. */
    ui.native_caps=(u8)(1u+((raw5^raw6)&1u));
    if (ui.active && (u16)key && !cat.bridge && report_in==report_out) {
        cat_preview_tap((u16)key,raw6&1u,clock_ms());
        ui.input_dirty=1;
    }
    ((void(*)(int,unsigned,unsigned))0x0805ac73u)(key,raw5,raw6);
}

void rainy_hook_native_status(unsigned battery,unsigned charge,unsigned mode)
{
    if (ui.known && ui.mode!=(u8)mode) ui.native_caps=0;
    if (mode!=1) ui.caps_synced=0;
    ui.battery=battery>100?100:(u8)battery;
    ui.charge=(u8)charge;
    ui.mode=(u8)mode;
    ui.known=1;
    ((void(*)(unsigned,unsigned,unsigned))0x0805ae0bu)(battery,charge,mode);
}

static unsigned valid(const u8 *p,u16 n)
{
    if (n<11 || n>241 || p[0]!=0xbe || p[1]!=0x1a || p[2]!=n || p[7] || p[n-1]!=0xed) return 0;
    unsigned sum=0;
    for(unsigned i=3;i<(unsigned)n-3u;++i) sum+=p[i];
    return (sum&65535u)==(unsigned)(p[n-3]|p[n-2]<<8);
}

/* Called by the stock UART interrupt after assembling a complete packet.
 * The normal receiver has only one completed-message slot. Key reports
 * need their own queue so a later native packet or release cannot erase
 * an earlier press before the main loop reads it. */
void rainy_hook_receive(u8 *destination,const u8 *packet,unsigned n)
{
    /* 0.71 controller's screen-only frame. Keep it out of the stock
     * command mailbox and the typing stream. */
    if (n==8u && packet[0]==0xbe && packet[1]==0x1c && packet[2]==8 &&
        packet[3]==0x52 && packet[4]==0x37 && packet[7]==0xed) {
        if (packet[5]==1 && packet[6]<=1) controller_caps=(u8)(1u+packet[6]);
        if (packet[5]==4 && packet[6]<=1) bar_request=packet[6];
        if (packet[5]==5 && packet[6]<=1) os_mode=(u8)(1u+packet[6]);
        if (packet[5]==2 && packet[6]==1)
            menu_message=(u16)(((menu_message+0x100u)&0xff00u)|(MENU_SCREEN<<4));
        if (packet[5]==3 && (packet[6]>>4)<=MENU_CONNECTION_EDIT) {
            const unsigned page=packet[6]>>4;
            const unsigned max_detail=page==MENU_LIGHT_EDIT?5u:page==MENU_CONNECTION_EDIT?4u:
                                      page>=MENU_LAYOUT?1u:3u;
            if ((packet[6]&15u)<=max_detail)
                menu_message=(u16)(((menu_message+0x100u)&0xff00u)|packet[6]);
        }
        return;
    }
    if (n==35u && packet[0]==0xbe && packet[1]==0x1a && packet[3]==13 && packet[4]==31 &&
        packet[5]==0x43 && packet[6]==0x4b) {
        if (packet[28]>1 || packet[29]>1 || packet[30]!=1 || packet[31] || !valid(packet,35))
            return;
        unsigned head=report_in, next=(head+1u)&(REPORT_QUEUE_SIZE-1u);
        if (next==report_out) {
            report_out=(u8)((report_out+1u)&(REPORT_QUEUE_SIZE-1u));
            ++replaced_reports;
        }
        CatReport *entry=&reports[head];
        entry->arrived=clock_ms();
        COPY_BYTES(entry->keys,packet+8,CAT_REPORT_SIZE);
        entry->fn=packet[28];
        entry->caps=packet[29];
        __asm__ volatile("" ::: "memory");
        report_in=(u8)next;
        ++received_reports;
        return;
    }
    ((void(*)(void*,const void*,unsigned))0x08036d61u)(destination,packet,n);
    R32((u32)destination+NATIVE_MAILBOX_LENGTH)=n;
}

static void ack(unsigned status,u16 value)
{
    const u8 reply[]={0xbe,0x1a,8,13,(u8)status,(u8)value,(u8)(value>>8),0xed};
    for(unsigned i=0;i<N(reply);++i) {
        unsigned spins=0;
        while (!(R32(0x40004c00u)&0x40u) && ++spins<4096u) {}
        if(spins==4096u) return;
        R32(0x40004c04u)=reply[i];
    }
}

/* Stock FatFs f_getfree. Its data sectors are 4096 bytes; use sectors
 * on the wire and distinguish an unreadable volume from a full one. */
static MENU_CODE u16 free_sectors(void)
{
    u32 clusters=0;
    const u8 *fs=0;
    unsigned result=((unsigned(*)(const char *,u32 *,const u8 **))0x0803d95bu)("0:",&clusters,&fs);
    if (result || !fs) return 0xffffu;
    unsigned size=*(const u16 *)(fs+0xau);
    if (!size || clusters>0xfffeu/size) return 0xffffu;
    return (u16)(clusters*size);
}

/* WOBHub has no CAT pause/resume handshake. BEGIN may destroy the GIF
 * surface and SLOT_DEL may switch slots synchronously. Drop our references
 * before dispatch; the next frame re-identifies S1 even after a failed BEGIN.
 * Only the stock handler owns the file transaction and its ACK. */
static MENU_CODE int release_for_stock(u8 sub)
{
    if (LCD_BUSY) {
        const u32 start=clock_ms();
        while (LCD_BUSY) {
            if (clock_ms()-start>=250u) {
                const u8 busy[]={0xbe,0x1a,8,sub,3,0,0,0xed};
                ((void(*)(const u8 *,unsigned))0x0805b607u)(busy,sizeof busy);
                return 0;
            }
        }
    }
    ui.active=0;
    ui.object=0;
    ui.surface=0;
    ui.next_open=0;
    ui.menu_active=0;
    if (ui.menu_buffer) CAT_FILE_FREE(ui.menu_buffer);
    ui.menu_buffer=0;
    ui.menu_status=0;
    ui.bar_ready=0;
    ui.bar_y=0;
    bar_release();
    unload_assets();
    return 1;
}

void rainy_hook_ips(const u8 *p,u16 n)
{
    if(!p || n<4) return;
    if(p[3]!=13) {
        if (((p[3]==1 && n==28) || (p[3]==12 && n==11)) && valid(p,n) &&
            !release_for_stock(p[3])) return;
        ((void(*)(const u8*,u16))0x080596adu)(p,n);
        return;
    }
    if (!valid(p,n)) {ack(FORMAT,0);return;}
    u16 seq=(u16)(p[5]|p[6]<<8);
    unsigned op=p[4];
    if (op==31) {
        if (n==35 && seq==0x4b43u && p[28]<=1 && p[29]<=1 && p[30]==1 && p[31]==0) {
            cat_apply_report(p+8,p[28],p[29],clock_ms());
            ui.input_dirty=1;
        }
        return;
    }
    if (op==32 && n==11 && seq<=1) {
        ui.caps_synced=ui.known && ui.mode==1 ? (u8)(1u+seq) : 0;
        ui.caps_sync_at=clock_ms();
        ack(DONE,seq);
        return;
    }
    if (op==0&&n==11) {ack(0xa5,0x364c);return;}
    if ((op==2||op==5)&&n==11) {
        if(LCD_BUSY){ack(BUSY,seq);return;}
        ui.suspended=op==2;
        ui.active=0;
        ui.surface=0;
        ui.next_open=0;
        if (op==2 && ui.file) {ack(BUSY,seq);return;}
        ack(DONE,seq);
        return;
    }
    if (op==11&&n==11) {
        u16 value;
        switch(seq) {
            case 0:value=0x5536;break;
            case 1:value=cat.last;break;
            case 2:value=ui.known?(ui.battery|ui.charge<<8):0xffff;break;
            case 3:value=ui.known?ui.mode:0xffff;break;
            case 5:value=ui.clock_started?((clock_ms()-ui.weather_start)/25000u)%7u:0;break;
            case 6:value=cat.face|(cat.wink<<2)|(cat.blink<<3)|(cat.star<<4)|
                         (cat_sleeping(clock_ms())<<5);break;
            case 7:value=ui.active;break;
            case 8:value=cat.rate>65535u ? 65535u : (u16)cat.rate;break;
            case 9:value=(ui.asset_ready?1:0)|(cat.bridge?2:0);break;
            case 10:value=(u16)cat.total;break;
            case 11:value=(u16)cat.streak;break;
            case 12:value=(cat.paws[0].held?1:0)|(cat.paws[1].held?2:0);break;
            case 13:value=0x4341;break;
            case 14:value=R16(0x1ffff7e0u);break;
            case 15:value=R8(0x1ffff7f3u);break;
            case 16:value=ui.asset_error;break;
            case 17:value=ui.cache_slots;break;
            case 18:value=CAT_SCREEN_REVISION;break;
#ifdef CAT_THEME_ID
            case 25:value=(u16)CAT_THEME_ID;break;
            case 26:value=(u16)(CAT_THEME_ID>>16);break;
#endif
            case 19:value=ui.render_ms;break;
            case 20:value=ui.press_ms;break;
            case 21:value=ui.press_pixels;break;
            case 22:value=ui.press_transfer_ms;break;
            case 23:value=received_reports;break;
            case 24:value=replaced_reports;break;
            case 27:value=(u16)caps_status(clock_ms());break;
            case 28:value=menu_message>>8;break;
            case 29:value=ui.menu_active;break;
            case 30:value=ui.menu_value;break;
            case 31:value=free_sectors();break;
            case 32:value=!ui.bar_hidden;break;
            case 33:value=os_mode;break;
            default:ack(RANGE,seq);return;
        }
        ack(0xb0u+seq,value);
        return;
    }
    ack(FORMAT,seq);
}

