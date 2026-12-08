"""Build the exact-version Rainy75 V2 0.71 CAPS and screen menu image."""
# SPDX-License-Identifier: MIT
import argparse
import json
from pathlib import Path

from assets import ROOT
from build import checked, digest, elf, far_call
from build_cat import assemble
from cat_compiler import compile_and_link

STOCK_SHA = 'c9ecade81300d083e3a067498e67401dd323668b76c26450ad23f758394ccbd4'
STOCK_SIZE = 293008
BASE = 0x2000
ORIGIN = BASE + STOCK_SIZE
# The established main application ends at the next 4 KiB boundary.
# The stock image ends at 0x49890 inside its final application sector.
LIMIT = 0x4a000
HIGHCODE_OFFSET = 0x1fffdffc
BOOT_ZERO_FILL = (0x21ac, bytes.fromhex('13 85 01 b3'), bytes.fromhex('13 85 81 b2'))
CALLS = (
    (0x5736, '03 15 07 00 ef f0 0f be', 'rainy_route_key'),
    (0xd54a, 'ef 90 af a4 ef b0 1f e2', 'rainy_display_tick'),
    (0xe1e4, 'ef 80 0f db ef b0 6f 98', 'rainy_display_tick'),
)


def build(stock_path, clang, out):
    stock = checked(stock_path, STOCK_SHA)
    if len(stock) != STOCK_SIZE:
        raise ValueError('Unexpected Rainy75 V2 0.71 application length')
    out.mkdir(parents=True, exist_ok=True)
    linker = out / 'main-071.ld'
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
    module = out / 'main-071.elf'
    compile_and_link(clang, ['--target=riscv32-none-elf', '-march=rv32imac',
                             '-mabi=ilp32', '-mno-relax', '-msmall-data-limit=0', '-Wl,--no-relax'],
                     out, linker, [ROOT / 'firmware/main/menu071.c'], module)

    def hooks(symbols):
        return [
            (address, bytes.fromhex(original), far_call(address + HIGHCODE_OFFSET, symbols[symbol]))
            for address, original, symbol in CALLS]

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
        'format': 'rainy75v2-main/071-link-v1',
        'target': 'main',
        'status': 'offline tested; hardware and WOBHub compatibility pending',
        'stockVersion': '0.71',
        'appPid': 0x3075,
        'iapPid': 0x3079,
        'applicationBase': BASE,
        'applicationEnd': LIMIT,
        'codeStart': ORIGIN,
        'codeBytes': sum(segment[4] for segment in segments if segment[0] == 1),
        'bytes': len(image),
        'sha256': digest(image),
        'stockSha256': STOCK_SHA,
        'screenRevision': 0x4365,
        'patches': patched,
    }
    (out / 'rainy75v2-main-071-link.bin').write_bytes(image)
    (out / 'manifest.json').write_text(json.dumps(manifest, indent=2) + '\n', encoding='utf-8')
    print(f'Main 0.71: {manifest["codeBytes"]} bytes of new code, SHA-256 {manifest["sha256"]}')
    return symbols


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--stock', type=Path, required=True)
    parser.add_argument('--clang', type=Path, required=True)
    parser.add_argument('--out', type=Path, required=True)
    args = parser.parse_args()
    build(args.stock, args.clang, args.out)
