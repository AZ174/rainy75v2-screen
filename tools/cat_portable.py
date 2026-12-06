"""Local launcher and artwork workflow for the Windows portable kit."""
import argparse
import hashlib
import json
import os
import shutil
import subprocess
import uuid
from pathlib import Path
from threading import Timer
from types import SimpleNamespace

from serve import Handler, ThreadingHTTPServer

ROOT = Path(__file__).resolve().parents[1]
ORIGINAL = ROOT / 'artwork' / 'original'
DRAFT = ROOT / 'artwork' / 'edit'
IMAGES = ROOT / 'images'


def browser():
    for var in ('ProgramFiles(x86)', 'ProgramFiles', 'LOCALAPPDATA'):
        base = os.environ.get(var)
        if base:
            for app in ('Microsoft/Edge/Application/msedge.exe', 'Google/Chrome/Application/chrome.exe'):
                candidate = Path(base) / app
                if candidate.is_file():
                    return candidate


def launch():
    with ThreadingHTTPServer(('127.0.0.1', 0), Handler) as server:
        url = f'http://127.0.0.1:{server.server_port}/web/cat.html'
        print(f'请用 Edge 或 Chrome 打开 {url}\n使用期间请保持本窗口打开。', flush=True)
        executable = browser()
        if executable:
            Timer(.15, subprocess.Popen, args=([str(executable), url],)).start()
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


def edit():
    if not DRAFT.exists():
        shutil.copytree(ORIGINAL, DRAFT)
    os.startfile(DRAFT)


def check_layers(layers):
    from PIL import Image
    from cat_assets import WEATHERS

    if (DRAFT/'keys.json').read_bytes() != (ORIGINAL/'keys.json').read_bytes():
        raise ValueError('keys.json 是原版落点表。请从 original 复制还原，再按原落点画键盘。')
    results = {}
    changed = []
    for source in layers:
        file = DRAFT / source.name
        if not file.is_file():
            raise ValueError(f'缺少 {file.name}，请从 original 复制对应层。')
        with Image.open(file) as layer, Image.open(source) as template:
            if layer.format != 'PNG' or layer.size != (320,172) or getattr(layer,'n_frames',1)!=1:
                raise ValueError(f'{file.name} 需要一张 320×172 PNG。')
            if 'A' not in layer.getbands() and 'transparency' not in layer.info:
                raise ValueError(f'{file.name} 缺少透明通道。请从原图层导出 PNG。')
            rgba = layer.convert('RGBA')
            alpha = rgba.getchannel('A')
            box = alpha.getbbox()
            reference = template.getchannel('A').getbbox()
            if not box or any(abs(a-b)>4 for a,b in zip(box, reference)):
                raise ValueError(f'{file.name} 的图案移出了原图层位置。请以原层外框 {reference} 对齐。')
            if file.stem in WEATHERS and alpha.crop((0,20,320,136)).getextrema() != (255,255):
                raise ValueError(f'{file.name} 的背景工作区需要完全不透明。')
            if file.stem == 'desk' and alpha.crop((0,136,320,172)).getextrema() != (255,255):
                raise ValueError('desk.png 的底部 36 行需要完全不透明。')
            if rgba.tobytes() != template.tobytes():
                changed.append(file.name)
            results[file.stem] = rgba
    return results, changed


def preview(layers, keys, out):
    from PIL import Image, ImageDraw
    from cat_assets import layout_artwork

    sheet = Image.new('RGB',(960,688),'#233a4a')
    frames = (
        ('spring',None,()),('summer','KeyA',('tap-mouth',)),('autumn','KeyJ',('blush',)),
        ('winter','Backspace',('sweat',)),('day',None,('glasses',)),('night',None,('wink-eye','heart')),
        ('rain',None,()),('spring','Enter',('star',)),('spring','Escape',('crown',)),
        ('summer','Space',('tap-mouth',)),('night',None,('sleeping',)),('day',None,('paws-full',)),
    )
    for index,(weather,key,details) in enumerate(frames):
        canvas=Image.new('RGBA',(320,172),'#233a4a')
        names=[weather,'body-ear' if key=='Space' else 'body','desk']
        if key:
            side='left' if 'left' in keys[key] else 'right'
            pose=keys[key][side]
            names.extend(['cap-'+key,pose['sprite']])
            if not pose['hides']:
                names.append('rest-right' if side=='left' else 'rest-left')
        else:
            names.extend(['rest-left','rest-right'])
        names.extend(details)
        for name in names:
            offset=-9 if key=='Backspace' and name in ('body','rest-left','rest-right','sweat') else 0
            canvas.alpha_composite(layout_artwork(name,layers[name]),dest=(offset,0))
        sheet.paste(canvas,(index%3*320,index//3*172))
    sheet.save(out/'preview.png')

    overlay=layers['desk'].copy()
    draw=ImageDraw.Draw(overlay)
    for key in keys.values():
        x,y=round(key['x']),round(key['y'])
        draw.ellipse((x-2,y-2,x+2,y+2),fill='#ff5940',outline='white')
    overlay.resize((960,516),Image.Resampling.NEAREST).save(out/'key-centers.png')


def build(show_preview=True):
    from build import checked, IPS_SHA
    from cat_assets import NATIVE_LAYOUT_LAYERS
    from build_cat import screen

    if not DRAFT.is_dir():
        raise ValueError('请先双击 02-Edit-Artwork.cmd 创建素材工作稿。')
    baseline = sorted(ORIGINAL.glob('*.png'))
    layers, changed = check_layers(baseline)
    if not changed:
        raise ValueError('工作稿与默认素材一致。请替换需要修改的 PNG 后再运行。')
    key_file=ORIGINAL/'keys.json'
    keys = json.loads(key_file.read_text(encoding='utf8'))
    fingerprint = hashlib.sha256()
    for name,image in layers.items():
        fingerprint.update(name.encode('ascii')+b'\0'+image.tobytes())
    theme_id = int.from_bytes(fingerprint.digest()[:4], 'little') or 1
    print('修改的图层 '+', '.join(changed), flush=True)
    work=(ROOT/'artwork'/'builds').resolve()
    work.mkdir(exist_ok=True)
    out=(work/uuid.uuid4().hex).resolve()
    if out.parent!=work:
        raise ValueError('生成目录不在素材工作区。')
    out.mkdir()
    try:
        snapshot=out/'art'
        snapshot.mkdir()
        for name,image in layers.items():
            image.save(snapshot/f'{name}.png')
        shutil.copyfile(key_file,snapshot/'keys.json')
        native_layout = NATIVE_LAYOUT_LAYERS - {Path(name).stem for name in changed}
        args=SimpleNamespace(art=snapshot,out=out,clang=ROOT/'runtime/llvm/bin/clang.exe',
                             glyph_folder=ROOT/'artwork/glyphs',font=None,theme_id=theme_id,
                             native_layout=native_layout)
        screen(args, checked(ROOT/'factory/ips-0.02.bin',IPS_SHA))
        built=out/'screen'
        preview(layers,keys,built)
        dest=IMAGES/'custom'
        dest.mkdir(exist_ok=True)
        for name in ('rainy75v2-ips-cat.bin','CAT.BIN','S1.GIF','preview.png','key-centers.png','manifest.json'):
            (built/name).replace(dest/name)
    finally:
        shutil.rmtree(out,ignore_errors=True)
    print(f'自定义素材编号 {theme_id:08X}。已生成 images/custom。\n先看预览，再打开工作台选择自定义屏幕和配套素材。')
    if show_preview:
        try:
            os.startfile(dest/'preview.png')
        except OSError:
            print('可在工作台点「自定义预览」，或手动打开 images/custom/preview.png。')


def main():
    args=argparse.ArgumentParser()
    args.add_argument('action',choices=('open','edit','build'))
    args.add_argument('--no-preview',action='store_true')
    options=args.parse_args()
    try:
        {'open':launch,'edit':edit,'build':lambda: build(not options.no_preview)}[options.action]()
    except (OSError, ValueError, subprocess.CalledProcessError) as error:
        print(f'操作未完成。{error}', flush=True)
        if isinstance(error,subprocess.CalledProcessError):
            print('如提示固件空间超限，请保留原图层位置并减少颜色或细碎纹理。')
        return 1
    return 0


if __name__=='__main__':
    raise SystemExit(main())
