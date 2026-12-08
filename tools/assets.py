"""Generate the screen pixel font and theme headers. SPDX-License-Identifier: MIT."""
import json,re,struct,zlib
from pathlib import Path

ROOT=Path(__file__).resolve().parents[1]
THEME_REQUIRED=('background','panel','shell','ink','accent')
THEME_SLOT_MAGIC=0x54353752
THEME_SLOT_VERSION=1
THEME_SLOT_SIZE=28
THEME_SLOT_FIELDS=('bg','panel','shell','ink','accent','muted','lyricsBorder','lyricsPanel')
def load(path):return json.loads(Path(path).read_text(encoding='utf8'))
def normalize_hex(color,label='color'):
 if not isinstance(color,str)or not re.fullmatch(r'#[0-9a-fA-F]{6}',color):raise ValueError(f'Invalid {label} hex color: {color!r}')
 return color.lower()
def rgb565(color):
 n=int(normalize_hex(color).removeprefix('#'),16);return ((n>>19)&31)<<11|((n>>10)&63)<<5|((n>>3)&31)
def theme_slot_values(theme):
    colors = [theme[key] for key in THEME_REQUIRED]
    colors += [theme.get('muted', theme['accent']),
               theme.get('lyricsBorder', theme['shell']),
               theme.get('lyricsPanel', theme['panel'])]
    return tuple(rgb565(color) for color in colors)
def theme_slot_bytes(theme):
 vals=theme_slot_values(theme)
 head=struct.pack('<I10H',THEME_SLOT_MAGIC,THEME_SLOT_VERSION,THEME_SLOT_SIZE,*vals)
 crc=zlib.crc32(head)&0xffffffff
 return head+struct.pack('<I',crc),vals,crc
def theme_slot_initializer(theme):
 _,vals,crc=theme_slot_bytes(theme)
 return '{'+','.join([f'0x{THEME_SLOT_MAGIC:08x}u',f'{THEME_SLOT_VERSION}u',f'{THEME_SLOT_SIZE}u']+[f'{v}u'for v in vals]+[f'0x{crc:08x}u'])+'}'

def headers(out):
    out.mkdir(parents=True,exist_ok=True)
    font=load(ROOT/'profiles/font.json')
    chars=[chr(c) for c in range(32,97)]+list('{|}~')
    grids=[font['ascii'][c] for c in chars]+[g['rows'] for g in font['icons']]
    rows=['/* SPDX-License-Identifier: MIT; generated editable pixel cells. */',
          'static const unsigned char cache_font[][7]={']
    rows+=[' {'+','.join(str(int(r,2)) for r in glyph)+'},' for glyph in grids]
    rows+=['};','static unsigned glyph_index(unsigned c){if(c>=97&&c<=122)c-=32;if(c>=128&&c<144)return 69+c-128;if(c>=32&&c<=126)return c-32-(c>=123?26:0);return 31;}']
    (out/'cache_font.h').write_text('\n'.join(rows)+'\n',encoding='utf-8')
    initializer=theme_slot_initializer(load(ROOT/'profiles/themes.json')['pink'])
    (out/'ui_assets.h').write_text(
        f'/* SPDX-License-Identifier: MIT */\n#define R75_THEME_INIT {initializer}\n',encoding='utf-8')
