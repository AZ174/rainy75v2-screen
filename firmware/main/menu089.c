/* SPDX-License-Identifier: MIT */
/* Exact Rainy75 V2 0.89 addresses. See tools/build_main_089.py. */
typedef unsigned char u8;
typedef unsigned short u16;
typedef unsigned int u32;

#define WORD(address) (*(volatile u32 *)(address))
#define BYTE(address) (*(volatile u8 *)(address))
#define GP 0x200120b0u
#define IPS_PRESENT WORD(GP+0x3c0u)
#define IPS_AWAKE WORD(GP-0x680u)
#define FN_LAYER WORD(GP-0x33cu)
#define HID_LEDS BYTE(GP-0x47cu)
/* Committed by the stock Fn+A/S worker before rebuilding the keymap. */
#define MAC_MODE BYTE(GP+0x5dfu)
#define LINK_MODE WORD(GP+0x370u)
#define BT_SLOT BYTE(GP+0x5feu)
#define TICKS WORD(GP-0x2c8u)
#define RGB_MODE BYTE(0x20018de8u)
#define RGB_BRIGHTNESS BYTE(0x20018decu)
#define KEYS ((const volatile u8 *)0x20013924u)
#define KEY_STRIDE 28u
#define PENDING 0x80u
#define MAC_SENT 0x04u
#define BAR_HELD 0x08u
#define BAR_DIRTY 0x10u
#define BAR_HIDDEN 0x20u
#define OS_REFRESH_PHASE 0x40u
#define OS_WAKE_SLOTS 3u
#define OS_SLOT_SHIFT 14u
#define MENU_TIME_MASK 0x3fffu
#define MENU_TICK_SHIFT 2u
#define RIGHT_CTRL 78u
#define HELD_MEDIA 0x80u

enum { UP, DOWN, OK, BACK, KEY_COUNT };
/* Preserve the older screen's original menu page numbers. */
enum { CLOSED, SCREEN, LIGHT, EFFECT, VOLUME, MEDIA,
       SCREEN_EDIT, LIGHT_EDIT, EFFECT_EDIT, VOLUME_EDIT, MEDIA_EDIT,
       LAYOUT, CONNECTION, LAYOUT_EDIT, CONNECTION_EDIT };
enum { OP_CAPS=1, OP_MENU=3, OP_BAR=4, OP_OS=5 };

typedef struct {
    u8 held[KEY_COUNT];             /* Key object index plus one, and a media flag. */
    u16 timing;                     /* Low 14 bits: menu time in 4 ms units. High 2 bits: OS retry slots. */
    u8 sent;                        /* Low two bits are the last CAPS state. */
    u8 view;                        /* View in high nibble, action or value in low nibble. */
} DisplayState;

/* Eight bytes between initialized data and BSS. The builder includes both
 * words in the stock zero-fill loop. */
#define display (*(volatile DisplayState *)0x20011be8u)
_Static_assert(sizeof(DisplayState)==8, "Display state must fit the alignment gap");

static const u16 actions[4][3]={
    {0x13d,0x13e,0x13b}, /* Native RGB brightness up/down and toggle. */
    {0x139,0x13a,0x137}, /* Native RGB effect next/previous and hue. */
    {0xc9,0xca,0xcb},    /* Consumer report bits 0, 1, 2. */
    {0xce,0xcf,0xcc},    /* Consumer report bits 5, 6, 3. */
};
#define STOCK_KEY ((void(*)(int,const volatile u8 *))0x20002c92u)

static void send_display(u8 operation,u8 value)
{
    const u8 frame[]={0xbe,0x1c,8,0x52,0x37,operation,value,0xed};
    ((void(*)(const u8 *,unsigned))0x200010eau)(frame,sizeof frame);
}

static void show(unsigned page,unsigned detail)
{
    if ((page>=SCREEN && page<=MEDIA) || page==LAYOUT || page==CONNECTION)
        detail=1; /* The screen can offer all seven entries. */
    display.view=(u8)((page<<4)|detail);
    display.sent|=PENDING;
}

/* The flash loop already called the first service. The RAM loop
 * replaces two consecutive JALs, so it must call both services. */
unsigned rainy_display_finish(void)
{
    unsigned stock_result=((unsigned(*)(void))0x20006e66u)();
    for (unsigned i=0;i<KEY_COUNT;++i) {
        unsigned index=display.held[i]&0x7fu;
        if (index && !KEYS[(index-1u)*KEY_STRIDE]) display.held[i]=0;
    }
    u8 sent=display.sent;
    if (!KEYS[(RIGHT_CTRL-1u)*KEY_STRIDE]) sent&=~BAR_HELD;
    if (!IPS_PRESENT || !IPS_AWAKE) {
        display.view=0;
        display.timing=0;
        display.sent=(sent&(BAR_HELD|BAR_HIDDEN))|BAR_DIRTY;
        return stock_result;
    }
    const u32 now=TICKS;
    const u16 timing=display.timing;
    const unsigned menu_age=((now>>MENU_TICK_SHIFT)-timing)&MENU_TIME_MASK;
    if (display.view && menu_age>=(10000u>>MENU_TICK_SHIFT)) {
        show(CLOSED,0);
        sent|=PENDING;
    }
    const u8 caps=(HID_LEDS>>1)&1u;
    const u8 mac=MAC_MODE&1u;
    const u8 phase=(now&1024u)?OS_REFRESH_PHASE:0;
    const u8 os=mac?MAC_SENT:0;
    const unsigned startup=!(sent&3u);
    const unsigned slots=timing>>OS_SLOT_SHIFT;
    const unsigned next_slot=slots && (sent&OS_REFRESH_PHASE)!=phase;
    /* Skip the first clock boundary, which can be immediately after wake.
     * The next two boundaries give an IPS time to boot before each retry. */
    if (startup)
        display.timing=(u16)((timing&MENU_TIME_MASK)|(OS_WAKE_SLOTS<<OS_SLOT_SHIFT));
    else if (next_slot)
        display.timing=(u16)(timing-(1u<<OS_SLOT_SHIFT));
    if ((sent&3u)!=1u+caps) send_display(OP_CAPS,caps);
    if (startup || (next_slot && slots<OS_WAKE_SLOTS) || (sent&MAC_SENT)!=os)
        send_display(OP_OS,mac);
    display.sent=(u8)((sent&(BAR_HELD|BAR_HIDDEN))|os|phase|(1u+caps));
    if (sent&PENDING) send_display(OP_MENU,display.view);
    if (sent&BAR_DIRTY) send_display(OP_BAR,!!(sent&BAR_HIDDEN));
    return stock_result;
}

unsigned rainy_display_tick(void)
{
    ((void(*)(void))0x200056bcu)();
    return rainy_display_finish();
}

static unsigned current_connection(void)
{
    const unsigned mode=LINK_MODE;
    if (mode==2u) return 0; /* USB */
    if (mode==1u) return 1; /* 2.4G */
    const unsigned slot=BT_SLOT;
    return slot<3u?slot+2u:2u;
}

static unsigned next_root(unsigned page,unsigned command)
{
    if (command==UP) {
        if (page==SCREEN) return CONNECTION;
        if (page==LAYOUT) return MEDIA;
        return page-1u;
    }
    if (page==CONNECTION) return SCREEN;
    return page==MEDIA?LAYOUT:page+1u;
}

/* The scan has resolved the Fn layer and hasn't built host reports yet. */
void rainy_route_key(unsigned unused,const volatile u8 *key,const short *mapping)
{
    (void)unused;
    /* 0.89 passes the resolved mapping address in a2. */
    /* Physical key object indices (one-based), verified against the
     * stock 0.89 base map. Chords work with the Fn layer mapped to
     * ordinary arrows, without changing settings in WOBHub. */
    static const u8 arrows[]={72,80,81,79}; /* Up, Down, Right, Left */
    unsigned page=display.view>>4;
    const unsigned index=(((unsigned)key-(unsigned)KEYS)/KEY_STRIDE)+1u;
    for (unsigned i=0;i<KEY_COUNT;++i) {
        const unsigned held=display.held[i];
        if ((held&0x7fu)!=index) continue;
        if ((held&HELD_MEDIA) && (page==VOLUME_EDIT || page==MEDIA_EDIT))
            STOCK_KEY(actions[page-LIGHT_EDIT][i],key);
        return;
    }

    if (index==RIGHT_CTRL && (display.sent&BAR_HELD)) return;
    int code=*mapping;
    if (index<HELD_MEDIA && key[1]==1 && FN_LAYER==1 && IPS_PRESENT && IPS_AWAKE) {
        if (index==RIGHT_CTRL) {
            display.sent=(display.sent^BAR_HIDDEN)|BAR_DIRTY|BAR_HELD;
            return;
        }
        unsigned command=0;
        while (command<KEY_COUNT && index!=arrows[command]) ++command;
        if (command<KEY_COUNT && (page || command==OK)) {
            unsigned detail=0, held=index;
            if (!page) page=SCREEN;
            else if (page<=MEDIA || page==LAYOUT || page==CONNECTION) {
                if (command==BACK) page=CLOSED;
                else if (command!=OK) page=next_root(page,command);
                else if (page==LAYOUT) {page=LAYOUT_EDIT;detail=MAC_MODE&1u;}
                else if (page==CONNECTION) {page=CONNECTION_EDIT;detail=current_connection();}
                else page+=SCREEN_EDIT-SCREEN;
            } else if (page==LAYOUT_EDIT || page==CONNECTION_EDIT) {
                const unsigned count=page==LAYOUT_EDIT?2u:5u;
                detail=display.view&15u;
                if (command==BACK) page=page==LAYOUT_EDIT?LAYOUT:CONNECTION;
                else if (command==OK) {
                    static const u16 transport[]={0x166,0x165,0x162,0x163,0x164};
                    /* Run the stock key action with the real Right key state.
                     * Bluetooth/2.4G use its release and hold in the stock worker. */
                    STOCK_KEY(page==LAYOUT_EDIT?0x15f+detail:transport[detail],key);
                } else {
                    detail=(detail+(command==UP?count-1u:1u))%count;
                }
            } else if (command==BACK) page-=SCREEN_EDIT-SCREEN;
            else {
                detail=command+1u;
                if (page>=LIGHT_EDIT) {
                    STOCK_KEY(actions[page-LIGHT_EDIT][command],key);
                    if (page==VOLUME_EDIT || page==MEDIA_EDIT) held|=HELD_MEDIA;
                }
            }
            if (page==LIGHT_EDIT)
                detail=(RGB_MODE&1u)?(RGB_BRIGHTNESS+25u)/51u:0;
            if (page!=(display.view>>4))
                for (unsigned i=0;i<KEY_COUNT;++i) display.held[i]&=~HELD_MEDIA;
            display.held[command]=(u8)held;
            display.timing=(u16)((display.timing&~MENU_TIME_MASK)|((TICKS>>MENU_TICK_SHIFT)&MENU_TIME_MASK));
            show(page,detail);
            return;
        }
    }
    STOCK_KEY(code,key);
}
