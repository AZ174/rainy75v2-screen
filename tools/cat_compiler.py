"""Invoke local LLVM and write its byte streams using Python. SPDX-License-Identifier: MIT."""
import subprocess
from pathlib import Path


def compile_and_link(clang, flags, include, linker, sources, output):
    """Run the freestanding compiler and linker without LLVM temporary files."""
    clang = Path(clang).resolve()
    lld = clang.with_name('ld.lld' + clang.suffix)
    compile_flags = [flag for flag in flags if not flag.startswith('-Wl,')]
    link_flags = [flag.removeprefix('-Wl,') for flag in flags if flag.startswith('-Wl,')]
    objects = []
    for source in sources:
        target = output.with_suffix('.' + source.stem + '.o')
        compiled = subprocess.check_output([
            str(clang), *compile_flags, '-ffreestanding', '-fno-builtin',
            '-Oz', '-Wall', '-Wextra', '-Werror', '-I', str(include),
            '-c', str(source), '-o', '-',
        ])
        target.write_bytes(compiled)
        objects.append(str(target))
    output.write_bytes(subprocess.check_output([
        str(lld), *link_flags, '-T', str(linker), *objects, '-o', '-',
    ]))
