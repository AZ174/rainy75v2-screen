"""Build the exact-version Rainy75 V2 0.89 CAPS and screen menu image."""
# SPDX-License-Identifier: MIT
import argparse
import json
from pathlib import Path

from assets import ROOT
from build import checked, digest, elf, far_call
from build_cat import assemble
from cat_compiler import compile_and_link
from cat_assets import SCREEN_REVISION

STOCK_SHA = '15fa7d4e7e54bd989150b8520ec43a73c3fd92bd2ce337c80c4927abecd3bb05'
STOCK_SIZE = 307628
BASE = 0x2000
ORIGIN = BASE + STOCK_SIZE
# WOBHub 20261211-1beta2 ends at 0x4d1ac. Only use the remaining
# space in this last 4 KiB sector, in 512-byte WCH programming units.
LIMIT = 0x4d800
assert ORIGIN < LIMIT <= ((ORIGIN + 4095) & ~4095) and (LIMIT - BASE) % 512 == 0
HIGHCODE_OFFSET = 0x1fffdffc
BOOT_ZERO_FILL = (0x21ac, bytes.fromhex('13 85 01 b4'), bytes.fromhex('13 85 81 b3'))
CALLS = (
    (0x5932, HIGHCODE_OFFSET, '03 15 06 00 ef f0 0f b6', 'rainy_route_key'),
    (0xe17e, HIGHCODE_OFFSET, 'ef 90 2f d4 ef a0 9f ce', 'rainy_display_tick'),
    # The second loop runs directly from flash. Leave its first call intact.
    (0x2726c, 0, '97 00 fe 1f e7 80 a0 bf', 'rainy_display_finish'),
)


def build(stock_path, clang, out):
    stock = checked(stock_path, STOCK_SHA)
    if len(stock) != STOCK_SIZE:
        raise ValueError('Unexpected Rainy75 V2 0.89 application length')
    out.mkdir(parents=True, exist_ok=True)
    linker = out / 'main-089.ld'
    linker.write_text(
        f'''ENTRY(rainy_display_tick)
PHDRS {{ app PT_LOAD FLAGS(5); }}
SECTIONS {{
    . = {ORIGIN:#x};
    .text : {{ *(.text*) *(.rodata*) }} :app
    .data : {{ *(.data*) }}
    .bss : {{ *(.bss*) *(COMMON) }}
    /DISCARD/ : {{ *(.comment*) *(.riscv.attributes*) }}
}}
ASSERT(SIZEOF(.data)==0 && SIZEOF(.bss)==0,"Unexpected static RAM")
ASSERT(. <= {LIMIT:#x}, "Patch exceeds the main application")
''', encoding='ascii')
    module = out / 'main-089.elf'
    compile_and_link(clang, ['--target=riscv32-none-elf', '-march=rv32imac',
                             '-mabi=ilp32', '-mno-relax', '-msmall-data-limit=0', '-Wl,--no-relax'],
                     out, linker, [ROOT / 'firmware/main/menu089.c'], module)

    def hooks(symbols):
        return [
            (address, bytes.fromhex(original), far_call(address + relocation, symbols[symbol]))
            for address, relocation, original, symbol in CALLS]

    image, patched = assemble(stock, module, BASE, ORIGIN, LIMIT, LIMIT - BASE, hooks)
    # This known CRT instruction is before the common builder's callsite
    # boundary. The vector table and the rest of the bootstrap stay intact.
    address, original, replacement = BOOT_ZERO_FILL
    offset = address - BASE
    if image[offset:offset+4] != original:
        raise ValueError('Stock CRT zero-fill boundary changed')
    image = image[:offset] + replacement + image[offset+4:]
    patched.insert(0, {'fileOffset': offset, 'bytes': 4})
    _, _, _, symbols, segments = elf(module.read_bytes())
    manifest = {
        'format': 'rainy75v2-main/089-link-v1',
        'target': 'main',
        'status': 'offline tested; hardware and WOBHub compatibility pending',
        'stockVersion': '0.89',
        'stockRelease': '20261211-1beta2',
        'appPid': 0x3075,
        'iapPid': 0x3079,
        'applicationBase': BASE,
        'applicationEnd': LIMIT,
        'codeStart': ORIGIN,
        'codeBytes': sum(segment[4] for segment in segments if segment[0] == 1),
        'bytes': len(image),
        'sha256': digest(image),
        'stockSha256': STOCK_SHA,
        'screenRevision': SCREEN_REVISION,
        'patches': patched,
    }
    (out / 'rainy75v2-main-089-link.bin').write_bytes(image)
    (out / 'manifest.json').write_text(json.dumps(manifest, indent=2) + '\n', encoding='utf-8', newline='\n')
    print(f'Main 0.89: {manifest["codeBytes"]} bytes of new code, SHA-256 {manifest["sha256"]}')
    return symbols


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--stock', type=Path, required=True)
    parser.add_argument('--clang', type=Path, required=True)
    parser.add_argument('--out', type=Path, required=True)
    args = parser.parse_args()
    build(args.stock, args.clang, args.out)
