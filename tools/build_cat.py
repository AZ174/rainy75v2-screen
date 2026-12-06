"""Build strictly version-bound Rainy75 V2 screen and key-state patches.
SPDX-License-Identifier: MIT
"""
import argparse
import hashlib
import json
import struct
from pathlib import Path

from PIL import Image

from assets import ROOT, generate
from build import IPS_SHA, checked, elf, jal, thumb_bl
from cat_compiler import compile_and_link
from cat_assets import CUSTOM_SCREEN_REVISION, DEFAULT_SCREEN_REVISION, generate as pack_assets

IPS_ORIGIN, IPS_LIMIT = 0x08080000, 0x08088000
IPS_BASE, MAIN_BASE = 0x08004000, 0x2000
MAIN_SHA='31a9eb80752c1f8c94951dd6e2e6776eeb216f47ba58919ca36f6e6d26f0e476'
MAIN_REPORT_COMPARE=0x14414
MAIN_STOCK_CALL=bytes.fromhex('9780ff1fe780407e')
IPS_RX_COPY=0x0805b674
IPS_RX_PUBLISH=0x0805b678
IPS_HOOKS=(
    (0x0807ca16,0x0807a600,'start'),(0x0805b5b8,0x080596ac,'ips'),
    (0x0807a73e,0x0802dca8,'gui'),(0x0807a760,0x0805b244,'image'),
    (0x0807a764,0x0805b030,'misc'),(0x0805b282,0x0805d6f2,'cached_draw'),
    (0x0805b462,0x0805ac72,'native_key'),(0x0805b53a,0x0805ae0a,'native_status'),
)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def assemble(stock, module, base, first, limit, size, hooks):
    _, _, _, symbols, segments=elf(module.read_bytes())
    assert size >= len(stock)
    image=bytearray(stock.ljust(size,b'\xff'))
    segments_written=[]
    for typ,off,va,pa,n,mem,flags,align in segments:
        if typ!=1 or not n:continue
        if not first<=va or not va+n<=limit or va-base<len(stock):
            raise ValueError(f'Out-of-bounds program section {va:#x}+{n}')
        if any(x!=0xff for x in image[va-base:va-base+n]):
            raise ValueError('Nonblank executable destination')
        image[va-base:va-base+n]=module.read_bytes()[off:off+n]
        segments_written.append((va,n))
    if not segments_written:
        raise ValueError('No code sections linked')
    patches=[]
    for address,old,new in hooks(symbols):
        at=address-base
        if at<512 or len(old)!=len(new) or image[at:at+len(old)]!=old:
            raise ValueError(f'Stock callsite changed at {address:#x}')
        image[at:at+len(old)]=new
        patches.append({'fileOffset':at,'bytes':len(old)})
    allowed={i for patch in patches for i in range(patch['fileOffset'],patch['fileOffset']+patch['bytes'])}
    if len(image)!=size or any(a!=b and i not in allowed for i,(a,b) in enumerate(zip(stock,image))):
        raise ValueError('Unexpected stock image modifications')
    return bytes(image), patches


def write(folder, target, filename, image, stock, patchlist=(), **extra):
    folder.mkdir(parents=True,exist_ok=True)
    (folder/filename).write_bytes(image)
    manifest=dict(format='rainy75v2-tft/build-v1', target=target, bytes=len(image),
                  status='offline validation; device validation pending', sha256=digest(image),
                  stockSha256=digest(stock), applicationBase=0x4000 if target=='ips' else 0x2000,
                  iapPid=0x3078 if target=='ips' else 0x3079, appPid=0x3075,
                  patches=patchlist, **extra)
    (folder/'manifest.json').write_text(json.dumps(manifest,indent=2)+'\n',encoding='utf8')
    print(target, filename, len(image), manifest['sha256'])


def marker_gif(art, target):
    im=Image.alpha_composite(Image.new('RGBA',(320,172),'#233a4a'),Image.open(art/'spring.png').convert('RGBA'))
    for label in ['body','desk','rest-left','rest-right']:
        im=Image.alpha_composite(im,Image.open(art/(label+'.png')).convert('RGBA'))
    im=im.convert('RGB').quantize(colors=249)
    palette=im.getpalette()
    palette.extend([0]*(768-len(palette)))
    markers=[(255,0,255),(0,255,0),(255,255,0),(0,0,255)]
    for i, rgb in enumerate(markers):
        idx=250+i
        palette[idx*3:idx*3+3]=rgb
        im.putpixel((i,0),idx)
    im.putpalette(palette)
    im.save(target,format='GIF',optimize=False,loop=0,duration=25000,disposal=1)
    assert Image.open(target).convert('RGB').crop((0,0,4,1)).getpixel((3,0))==markers[3]


def screen(args, stock):
    out=args.out/'screen'
    out.mkdir(parents=True,exist_ok=True)
    # Generate the existing pixel font and retain the workbench's theme record.
    generate(ROOT/'profiles/keys.json','pink',out/'upstream-art',out)
    theme_id=getattr(args,'theme_id',None)
    pack_assets(args.art,out/'cat_assets.h',args.font,
                glyph_folder=getattr(args,'glyph_folder',None),theme_id=theme_id,
                native_layout=getattr(args,'native_layout',()))
    gif=out/'S1.GIF'
    marker_gif(args.art,gif)
    module=out/'module.elf'
    compile_and_link(args.clang,['--target=arm-none-eabi','-mcpu=cortex-m4','-mthumb','-mfloat-abi=soft'],
                     out,ROOT/'firmware/ips-lyrics/linker.ld',
                     [ROOT/'firmware/ips/cat_ui.c',ROOT/'firmware/ips/cat_game.c'],module)
    def hooks(symbols):
        return [(addr,thumb_bl(addr,old),thumb_bl(addr,symbols['rainy_hook_'+entry]))
                for addr,old,entry in IPS_HOOKS if entry not in ('cached_draw','misc')]+[
            (IPS_RX_COPY,thumb_bl(IPS_RX_COPY,0x08036d60),
             thumb_bl(IPS_RX_COPY,symbols['rainy_hook_receive'])),
            # The hook publishes native packets itself. CAT reports bypass
            # the single message slot, so its length must stay untouched.
            (IPS_RX_PUBLISH,bytes.fromhex('c4f80458'),bytes.fromhex('aff30080')),
        ]
    image,patches=assemble(stock,module,IPS_BASE,IPS_ORIGIN,IPS_LIMIT,IPS_LIMIT-IPS_BASE,hooks)
    asset=(out/'CAT.BIN').read_bytes()
    write(out,'ips','rainy75v2-ips-cat.bin',image,stock,patches,variant='cat-v1',
          requiredFlashKiB=1024,requiredSeries=13,codeStart=IPS_ORIGIN,imageEnd=IPS_LIMIT,
          iapEraseEnd=0x080c0000,assetSha256=digest(asset),assetBytes=len(asset),
          s1Sha256=digest(gif.read_bytes()),stockVersion='0x0002',protocol='CAT1',
          screenRevision=CUSTOM_SCREEN_REVISION if theme_id is not None else DEFAULT_SCREEN_REVISION,
          **({'themeId':theme_id} if theme_id is not None else {}))


def probe_screen(args, stock):
    """Build the upstream short image for devices that cannot report chip capacity."""
    out=args.out/'probe-screen'
    out.mkdir(parents=True,exist_ok=True)
    generate(ROOT/'profiles/keys.json','pink',out/'upstream-art',out)
    module=out/'module.elf'
    compile_and_link(args.clang,['--target=arm-none-eabi','-mcpu=cortex-m4','-mthumb','-mfloat-abi=soft'],
                     out,ROOT/'firmware/ips/linker.ld',
                     [ROOT/'firmware/ips/native_ui.c',ROOT/'firmware/ips/rtc.c'],module)
    def hooks(symbols):
        return [(addr,thumb_bl(addr,old),thumb_bl(addr,symbols['rainy_hook_'+entry]))
                for addr,old,entry in IPS_HOOKS]
    image,patches=assemble(stock,module,IPS_BASE,0x0807ec90,0x08080000,507904,hooks)
    write(out,'ips','rainy75v2-ips-probe.bin',image,stock,patches,stockVersion='0x0002',protocol='L6')


def main_board(args, stock):
    out=args.out/'main'
    out.mkdir(parents=True,exist_ok=True)
    module=out/'module.elf'
    first=(MAIN_BASE+len(stock)+15)&~15
    limit=0x49000
    linker=out/'cat.ld'
    linker.write_text(
        f"""ENTRY(rainy_cat_report)
PHDRS {{ probe PT_LOAD FLAGS(5); }}
SECTIONS {{
 . = {first:#x};
 .text : {{ *(.text*) *(.rodata*) }} :probe
 .data : {{ *(.data*) }}
 .bss : {{ *(.bss*) *(COMMON) }}
 /DISCARD/ : {{ *(.eh_frame*) *(.comment*) *(.riscv.attributes*) }}
}}
ASSERT(SIZEOF(.data)==0 && SIZEOF(.bss)==0, "Unexpected static RAM")
ASSERT(.<={limit:#x}, "Overlaps reserved clock page")
""",encoding='ascii')
    compile_and_link(args.clang,['--target=riscv32-none-elf','-march=rv32imac','-mabi=ilp32',
                     '-mno-relax','-msmall-data-limit=0','-Wl,--no-relax'],
                     out,linker,[ROOT/'firmware/main/cat_keys.c'],module)
    def hooks(symbols):
        dest=symbols['rainy_cat_report']
        return [(MAIN_REPORT_COMPARE,MAIN_STOCK_CALL,
                 jal(MAIN_REPORT_COMPARE,dest,1)+struct.pack('<I',0x13))]
    image,patches=assemble(stock,module,MAIN_BASE,first,limit,294912,hooks)
    write(out,'main','rainy75v2-main-cat-064.bin',image,stock,patches,
          stockVersion='0.64',protocol='CAT1',codeStart=first,imageEnd=limit)


if __name__=='__main__':
    p=argparse.ArgumentParser()
    p.add_argument('--art',type=Path,required=True)
    p.add_argument('--ips-stock',type=Path,required=True)
    p.add_argument('--main-stock',type=Path,required=True)
    p.add_argument('--clang',type=Path,required=True)
    p.add_argument('--out',type=Path,required=True)
    p.add_argument('--font',default='C:/Windows/Fonts/msyhbd.ttc')
    a=p.parse_args()
    a.out=a.out.resolve()
    ips=checked(a.ips_stock,IPS_SHA)
    main=checked(a.main_stock,MAIN_SHA)
    screen(a,ips)
    probe_screen(a,ips)
    main_board(a,main)
    write(a.out/'restore-screen','ips','rainy75v2-ips-restore.bin',ips.ljust(507904,b'\xff'),ips)
    write(a.out/'restore-main','main','rainy75v2-main-restore.bin',main.ljust(294912,b'\xff'),main)

