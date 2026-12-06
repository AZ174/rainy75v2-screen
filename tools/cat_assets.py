"""Pack native-size prototype layers for the AT32 renderer. SPDX-License-Identifier: MIT."""
import argparse
import binascii
import json
import struct
from collections import deque
from io import BytesIO
from pathlib import Path
from zipfile import ZipFile

from PIL import Image, ImageChops, ImageDraw, ImageFont


KEY_CODES = {f'Key{c}':4+i for i,c in enumerate('ABCDEFGHIJKLMNOPQRSTUVWXYZ')}
KEY_CODES.update({f'Digit{c}':30+i for i,c in enumerate('1234567890')})
KEY_CODES.update(Enter=40, Escape=41, Backspace=42, Tab=43, Space=44, Minus=45,
                 Equal=46, BracketLeft=47, BracketRight=48, Backslash=49,
                 Semicolon=51, Quote=52, Backquote=53, Comma=54, Period=55,
                 Slash=56, CapsLock=57, Insert=73, Home=74, PageUp=75, Delete=76,
                 End=77, PageDown=78, ArrowRight=79, ArrowLeft=80, ArrowDown=81,
                 ArrowUp=82, ControlLeft=224, ShiftLeft=225, AltLeft=226,
                 MetaLeft=227, ControlRight=228, ShiftRight=229, AltRight=230,
                 MetaRight=231, Fn=401)
KEY_CODES.update({f'F{i}':57+i for i in range(1,13)})
CAT_PAGE_BYTES = 4096

WEATHERS = ('spring','summer','autumn','winter','day','rain','night')
MODE_LABELS = {'mode-wired':'有线','mode-wireless':'无线','mode-bluetooth':'蓝牙'}
NATIVE_LAYOUT_LAYERS = {'stats-labels','wpm',*MODE_LABELS}
LAYOUT_LAYERS = NATIVE_LAYOUT_LAYERS | {'paws-empty','paws-full'}
DEFAULT_SCREEN_REVISION = 0x4358
CUSTOM_SCREEN_REVISION = 0x4359
ASSETS = (
    *WEATHERS, 'desk', 'body', 'body-ear', 'rest-left', 'rest-right', 'tap-mouth',
    'blush', 'sweat', 'glasses', 'sleeping', 'wink-eye', 'heart', 'star','crown',
    'stats-labels', 'mode-wired', 'mode-wireless', 'mode-bluetooth', 'wpm', 'caps',
    'paws-empty', 'paws-full'
)
HAN = {
    40:'回车', 41:'退出', 42:'退格', 43:'制表', 44:'空格', 57:'大写', 74:'行首',
    75:'上页', 76:'删除', 77:'行尾', 78:'下页', 79:'→', 80:'←', 81:'↓', 82:'↑',
    224:'控制', 225:'上档', 226:'切换', 227:'系统',
}


def rgb565(r,g,b):
    return ((r*31+127)//255)<<11 | ((g*63+127)//255)<<5 | ((b*31+127)//255)


def token_stream(data):
    """00LLLLLL literal; 01LLLLLL solid run; 1LLLDDDD + DDDDDDDD backreference."""
    index = {}
    packed, literals = bytearray(), bytearray()
    def flush():
        if not literals:
            return
        packed.append(len(literals)-1)
        packed.extend(literals)
        literals.clear()
    i=0
    while i < len(data):
        run = 1
        while run < min(66,len(data)-i) and data[i+run] == data[i]:
            run += 1
        best, distance = 0, 0
        if i+3 <= len(data):
            offsets = index.get(data[i:i+3],())
            for p in reversed(offsets):
                if i-p>2048:
                    break
                length=3
                while length<min(10,len(data)-i) and data[p+length]==data[i+length]:length+=1
                if length>best:best,distance=length,i-p
                if best==10:break
        if run>=3 and run>=best:
            flush()
            packed.extend([0x40 | (run-3),data[i]])
            count=run
        elif best>=3:
            flush()
            j=distance-1
            packed.extend([0x80 | (best-3)<<4 | (j>>8), j&255])
            count=best
        else:
            literals.append(data[i])
            if len(literals)==64:flush()
            count=1
        for pos in range(i,i+count):
            if pos+3<=len(data):
                index.setdefault(data[pos:pos+3],deque(maxlen=28)).append(pos)
        i+=count
    flush()
    return packed


def pack_sprite(im, colors):
    rgba = im.convert('RGBA')
    crop = rgba.getbbox()
    if crop is None:
        raise ValueError('Empty asset')
    x,y,x1,y1 = crop
    rgba = rgba.crop(crop)
    # Preserve fully transparent pixels and opaque interiors separately.
    colorset = rgba.quantize(colors=colors, method=Image.Quantize.FASTOCTREE).convert('RGBA')
    pixels, palette, lookup = bytearray(), [(0,0)], {(0,0):0}
    for src, color in zip(rgba.getdata(), colorset.getdata()):
        opacity = (src[3]+8)//17
        if not opacity:
            pixels.append(0)
            continue
        pair=(rgb565(*color[:3] if color[3] else src[:3]), opacity)
        if pair not in lookup:
            if len(palette)==256:
                pair=min(palette[1:],key=lambda old:abs(old[0]-pair[0])+4096*abs(old[1]-pair[1]))
            else:
                lookup[pair]=len(palette)
                palette.append(pair)
        pixels.append(lookup[pair])
    return (x,y,x1-x,y1-y), palette, token_stream(bytes(pixels))


def number_rows(values, fmt, width=20):
    return '\n'.join('  '+','.join(fmt(x) for x in values[i:i+width])+',' for i in range(0,len(values),width))


def label_asset(label,font,size):
    im=Image.new('RGBA',(320,172))
    face=ImageFont.truetype(font, size)
    draw=ImageDraw.Draw(im)
    draw.text((0,0),label,font=face,fill='#21394a',stroke_width=0)
    return im.crop(im.getbbox()).convert('RGBA')


def layout_artwork(name, image, face=None):
    if name not in LAYOUT_LAYERS:
        return image
    placed = Image.new('RGBA', image.size)

    def resize(part, x, y, width, height):
        box = part.getbbox()
        if box:
            layer = part.crop(box).resize((width, height), Image.Resampling.BICUBIC)
            alpha = layer.getchannel('A').point(lambda value: 1.25*value-32)
            layer.putalpha(alpha)
            placed.alpha_composite(layer, dest=(x, y))

    def label(part, words, x, y, width, height, color):
        if face is None:
            resize(part, x, y, width, height)
            return

        # Fit the typeface to the native pixel grid before applying coverage levels.
        for font in (face, face.font_variant(size=face.size-1)):
            left, top, right, bottom = font.getbbox(words)
            mask = Image.new('L', (right-left, bottom-top))
            ImageDraw.Draw(mask).text((-left, -top), words, font=font, fill=255)
            box = mask.getbbox()
            if box and box[2]-box[0] <= width and box[3]-box[1] <= height:
                mask = mask.crop(box)
                break
        else:
            resize(part, x, y, width, height)
            return
        mask = mask.point(lambda value: 85*round(value/85))
        layer = Image.new('RGBA', mask.size, color)
        layer.putalpha(mask)
        placed.alpha_composite(layer, dest=(x+(width-mask.width)//2, y+(height-mask.height)//2))

    if name == 'stats-labels':
        label(image.crop((0, 0, 60, 172)), '连击', 12, 119, 24, 14, '#39586a')
        label(image.crop((60, 0, 320, 172)), '最高', 75, 119, 24, 14, '#39586a')
    elif name == 'wpm':
        label(image, '词/分', 285, 4, 27, 13, '#d6f3ee')
    elif name in MODE_LABELS:
        if name == 'mode-wired' and face is not None:
            draw = ImageDraw.Draw(placed)
            draw.rounded_rectangle((73, 4, 83, 11), radius=2, outline='#d6f3ee')
            draw.rectangle((78, 12, 78, 15), fill='#d6f3ee')
            draw.line((76, 5, 76, 7), fill='#d6f3ee')
            draw.line((80, 5, 80, 7), fill='#d6f3ee')
        else:
            resize(image.crop((0, 0, 74, 172)), 73, 4, 11, 12)
        label(image.crop((74, 0, 320, 172)), MODE_LABELS[name], 88, 4, 23, 12, '#d6f3ee')
    elif name in ('paws-empty', 'paws-full'):
        # Separate the five original badges in their gaps before tightening the row.
        edges = (0, 29, 50, 70, 91, 320)
        for left, right, shift in zip(edges, edges[1:], (0, -3, -5, -8, -10)):
            part = image.crop((left, 0, right, 172))
            box = part.getbbox()
            if box:
                placed.alpha_composite(part.crop(box), dest=(left+box[0]+shift, box[1]+8))
    return placed


def weather_assets(stream, folder):
    """Compose approved idle poses with the same cat layers used for typing."""
    actors = {name: Image.open(folder/f'{file}.png').convert('RGBA')
              for name, file in [('body','body'), ('desk','desk'),
                                 ('restLeft','rest-left'), ('restRight','rest-right')]}
    definitions, table, unique = [], [], {}
    crop_cache = {}
    desk_alpha = actors['desk'].getchannel('A').point(lambda a: 255-a)
    with ZipFile(Path(__file__).resolve().parent.parent/'assets/cat-weather.zip') as art:
        manifest = json.loads(art.read('clips.json'))
        overlays = {}
        for name, clip in manifest['clips'].items():
            label = 'CAT_CLIP_'+name.upper()
            for key,value in [('BASE',len(table)),('COUNT',len(clip['frames'])),('START',clip['start'])]:
                definitions.append(f'#define {label}_{key} {value}u')
            for recipe in clip['frames']:
                frame = Image.new('RGBA',(320,172))
                for layer,*coords in recipe:
                    if layer == 'desk':
                        frame.putalpha(ImageChops.multiply(frame.getchannel('A'),desk_alpha))
                        continue
                    if layer in actors:
                        src = actors[layer]
                        if len(coords)==8:
                            x,y,w,h,dx,dy,dw,dh = coords
                            key = layer,x,y,w,h,dw,dh
                            if key not in crop_cache:
                                piece = src.crop((x,y,x+w,y+h))
                                crop_cache[key] = piece.resize((dw,dh),Image.Resampling.NEAREST)
                            src = crop_cache[key]
                        else:
                            dx,dy = coords
                    else:
                        if layer not in overlays:
                            overlays[layer] = Image.open(BytesIO(art.read(layer))).convert('RGBA')
                        src = overlays[layer]
                        dx,dy = coords
                    frame.alpha_composite(src,(dx,dy))
                bounds = frame.getbbox()
                if bounds is None:
                    table.append((0,0,0,0,0,0,0))
                    continue
                key = bounds,frame.crop(bounds).tobytes()
                if key not in unique:
                    box,palette,data = pack_sprite(frame,60)
                    colors = b''.join(((rgb<<4)|alpha).to_bytes(3,'little') for rgb,alpha in palette)
                    if len(stream)%CAT_PAGE_BYTES+len(colors)>CAT_PAGE_BYTES:
                        stream.extend(bytes(-len(stream)%CAT_PAGE_BYTES))
                    offset = len(stream)
                    stream.extend(colors)
                    start = len(stream)
                    stream.extend(data)
                    unique[key] = (start,0,*box,start-offset)
                table.append(unique[key])
    stream.extend(bytes(-len(stream)%16))
    definitions.append(f'#define CAT_CLIP_TABLE {len(stream)}u')
    for record in table:
        stream.extend(struct.pack('<I6H',*record))
    shade=manifest['shade']
    left=next(i for i,y in enumerate(shade) if y<172)
    right=max(i for i,y in enumerate(shade) if y<172)+1
    definitions.extend([f'#define CAT_SHADE_X {left}u','static const u8 rain_shade[]={',
                        number_rows(shade[left:right],str),'};'])
    return definitions


def generate(folder, out, font, *, glyph_folder=None, theme_id=None, native_layout=()):
    keys=json.loads((folder/'keys.json').read_text(encoding='utf8'))
    combined=[]
    sprites={}
    status_face = ImageFont.truetype(font, 12) if font is not None and theme_id is None else None
    def add(name, im, colors):
        box,palette,bits=pack_sprite(im,colors)
        sprites[name]=(len(combined),box,palette,bits)
        combined.append(name)
    for name in ASSETS:
        if name in native_layout:
            layer=Image.open(glyph_folder/f'layout-{name}.png').convert('RGBA')
        else:
            image=Image.open(folder/f'{name}.png').convert('RGBA')
            layer=layout_artwork(name,image,status_face)
        add(name,layer,64 if name in WEATHERS or name=='desk' else 28)
    for code in keys:
        for side in ('left','right'):
            if side in keys[code]:
                sprite=keys[code][side]['sprite']
                add(sprite,Image.open(folder/f'{sprite}.png'),12)
        keycap='cap-'+code
        add(keycap,Image.open(folder/f'{keycap}.png'),4)
    for code, name in HAN.items():
        for size in (7,24):
            sprite=f'glyph-{code}-{size}'
            image=Image.open(glyph_folder/f'{sprite}.png') if glyph_folder else label_asset(name,font,size)
            add(sprite,image,8)
    stream=bytearray(); embedded=bytearray(); palettes=[]; meta=[]
    defines=[]; key_lines=[]; glyph_lines=[]; palette_at={}
    frequent = {'tap-mouth'}
    for name in combined:
        i,(x,y,w,h),palette,data=sprites[name]
        in_flash = name in ('body','rest-left','rest-right')
        target = embedded if in_flash else stream
        if name in frequent:
            # Keep the most common overlays in program flash for faster redraws.
            address=len(embedded)|0x80000000
            embedded.extend(data)
        else:
            address=len(target)|(0x80000000 if in_flash else 0)
        palette_key=tuple(palette)
        if palette_key not in palette_at:
            palette_at[palette_key]=len(palettes)
            palettes.extend((rgb<<4)|alpha for rgb,alpha in palette)
        meta.append((address,palette_at[palette_key],x,y,w,h,0))
        target.extend(data)
        defines.append('#define CAT_'+name.upper().replace('-','_')+' '+str(i)+'u')
    for code,k in keys.items():
        left=k.get('left');right=k.get('right')
        def pose(item):
            return (sprites[item['sprite']][0]+1) if item else 0
        key_lines.append(f'  {{{KEY_CODES[code]},{round(k["x"])},{round(k["y"])},{pose(left)},'
                         f'{pose(right)},{sprites["cap-"+code][0]},{int(bool(left and left["hides"]))},'
                         f'{int(bool(right and right["hides"]))}}},')
    for code in HAN:
        glyph_lines.append(f'  {{{code},{sprites[f"glyph-{code}-7"][0]},'
                           f'{sprites[f"glyph-{code}-24"][0]}}},')
    clip_definitions=weather_assets(stream,folder)
    stream.extend(bytes((-len(stream))%4))
    payload = bytes(stream)
    out.with_name('CAT.BIN').write_bytes(payload)
    result=['/* Automatically generated from the approved native-size artwork. */',
            f'#define CAT_SCREEN_REVISION 0x{(CUSTOM_SCREEN_REVISION if theme_id is not None else DEFAULT_SCREEN_REVISION):04x}u',
            *([f'#define CAT_THEME_ID 0x{theme_id:08x}u'] if theme_id is not None else []),
            *defines,*clip_definitions,
            f'#define CAT_PAGE_BYTES {CAT_PAGE_BYTES}u',
            f'#define CAT_ASSET_BYTES {len(payload)}u',
            f'#define CAT_ASSET_CRC 0x{binascii.crc32(payload):08x}u',
            'static const u8 embedded_stream[]={',number_rows(embedded,str),'};',
            'static const u8 sprite_palette[]={',
            number_rows(bytes().join(v.to_bytes(3,'little') for v in palettes),str),'};',
            'static const CatSprite sprites[]={',
            *('  {'+','.join(map(str,m))+'},' for m in meta),'};',
            'static const CatKey keys[]={',*key_lines,'};',
            'static const CatGlyph glyphs[]={',*glyph_lines,'};','']
    out.write_text('\n'.join(result),encoding='utf8')
    print(f'{len(sprites)} sprites, {len(stream)} external bytes, {len(embedded)} embedded + {len(palettes)*3} palette bytes')
    for name in ASSETS:
        print(f'{name:15} {len(sprites[name][3]):6}')
    print('Keyboard key sprites',sum(len(v[3]) for k,v in sprites.items() if k.startswith('key-')))


if __name__=='__main__':
    ap=argparse.ArgumentParser()
    ap.add_argument('folder',type=Path)
    ap.add_argument('output',type=Path)
    ap.add_argument('--font',default='C:/Windows/Fonts/msyhbd.ttc')
    args=ap.parse_args()
    generate(args.folder,args.output,args.font)

