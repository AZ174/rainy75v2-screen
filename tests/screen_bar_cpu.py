"""Exercise the packaged IPS image with Unicorn 2.1.4 and a simulated LCD."""

# SPDX-License-Identifier: MIT
from pathlib import Path
import struct
from unicorn import (
    Uc,
    UC_ARCH_ARM,
    UC_MODE_MCLASS,
    UC_MODE_THUMB,
    UC_HOOK_CODE,
    UC_HOOK_MEM_WRITE,
)
from unicorn.arm_const import UC_ARM_REG_R0, UC_ARM_REG_SP, UC_ARM_REG_PC, UC_ARM_REG_LR

folder = Path(__file__).resolve().parents[1] / "images/link-screen"
asset = (folder / "CAT.BIN").read_bytes()
cpu = Uc(UC_ARCH_ARM, UC_MODE_THUMB | UC_MODE_MCLASS)
cpu.mem_map(0x08000000, 0x100000)
cpu.mem_map(0x20000000, 0x60000)
cpu.mem_map(0x40004000, 0x1000)
cpu.mem_write(0x08004000, (folder / "rainy75v2-ips-cat.bin").read_bytes())
write = cpu.mem_write
reg = cpu.reg_read
slot = 0x2003EDB2
obj = 0x20010000
pixels = obj + 0x166C
packet = 0x20003000
now = 100
pos = 0
blocks = set()
draws = []
screen = bytearray(320 * 172 * 2)
invalidations = []


def word(addr, value):
    write(addr, struct.pack("<I", value))


def stub(uc, addr, size, data):
    global pos
    a, b, c, d = (reg(UC_ARM_REG_R0 + i) for i in range(4))
    result = 0
    if addr == 0x0803A2BA:
        result = now
    elif addr == 0x08025C08:
        assert a <= 0x3000
        result = next(
            ptr for ptr in range(0x20040000, 0x2005C000, 0x3000) if ptr not in blocks
        )
        blocks.add(result)
    elif addr == 0x0802AB34:
        blocks.remove(a)
    elif addr == 0x0803C804:
        pos = 0
        word(a + 12, len(asset))
    elif addr == 0x0803D098:
        pos = b
    elif addr == 0x0803CCC8:
        write(b, asset[pos : pos + c])
        pos += c
        word(d, c)
    elif addr == 0x08036D40:
        write(a, bytes(cpu.mem_read(b, c)))
        result = a
    elif addr == 0x0802A7F0:
        result = 0x20004000
        word(result + 16, 0x20004500)
    elif addr == 0x080305C2:
        invalidations.append(a)
    elif addr in (0x0805D6F2, 0x0805D68A):
        src = int.from_bytes(cpu.mem_read(reg(UC_ARM_REG_SP), 4), "little")
        assert a + c <= 320 and b + d <= 172
        draws.append((a, b, c, d))
        for i in range(d):
            dst = ((b + i) * 320 + a) * 2
            screen[dst : dst + c * 2] = cpu.mem_read(src + i * c * 2, c * 2)
    uc.reg_write(UC_ARM_REG_R0, result)
    uc.reg_write(UC_ARM_REG_PC, reg(UC_ARM_REG_LR))


for addr in (
    0x0803A2BA,
    0x08025C08,
    0x0802AB34,
    0x0803C804,
    0x0803D098,
    0x0803CCC8,
    0x0803D074,
    0x08036D40,
    0x0802A7F0,
    0x080305C2,
    0x0805D6F2,
    0x0805D68A,
    0x0805B244,
    0x0807A600,
):
    cpu.hook_add(UC_HOOK_CODE, stub, begin=addr, end=addr)


def call(site, *args):
    # Execute each actual patched BL and stop at its return address.
    sp = 0x2000F000
    cpu.reg_write(UC_ARM_REG_SP, sp)
    for i, v in enumerate(args[:4]):
        cpu.reg_write(UC_ARM_REG_R0 + i, v)
    if len(args) > 4:
        word(sp, args[4])
    cpu.emu_start(site | 1, site + 4, count=60000000)
    assert reg(UC_ARM_REG_PC) == site + 4, hex(reg(UC_ARM_REG_PC))


def message(op, value):
    write(packet, bytes([190, 28, 8, 82, 55, op, value, 237]))
    call(0x0805B674, 0, packet, 8)


def query(field):
    write(packet, bytes([190, 26, 11, 13, 11, field, 0, 0, 24 + field, 0, 237]))
    call(0x0805B5B8, packet, 11)


def show(visible):
    for _ in range(12):
        call(0x0807A760)
    reply.clear()
    query(32)
    assert reply == [190, 26, 8, 13, 208, int(visible), 0, 237], reply


def select(index, gif=True, cat=False):
    write(slot, bytes([index, 0]))
    word(0x2003EDE8, obj if gif else 0)
    write(0x2003EDBA, struct.pack("<4H", 320, 172, 0, 0))
    word(obj + 0x658, pixels)
    word(obj + 0x65C, pixels + len(screen))
    word(obj + 0x33C, 256)
    marker = bytes.fromhex("ff00ff 00ff00 ffff00 0000ff")
    write(obj + 0x340 + 3 * 250, marker if cat else bytes(12))
    write(pixels, b"\x55" * len(screen))


reply = []
word(0x40004C00, 0x40)
cpu.hook_add(
    UC_HOOK_MEM_WRITE,
    lambda uc, t, addr, n, v, data: reply.append(v),
    begin=0x40004C04,
    end=0x40004C04,
)
call(0x0807CA16)
select(2, cat=True)
show(True)
assert draws[-1] == (0, 0, 320, 172)
cat_bar = screen[: 20 * 320 * 2]
assert len(set(cat_bar)) > 3
message(4, 1)
show(False)
assert screen[: len(cat_bar)] != cat_bar
message(3, 0x11)
show(True)
assert screen[: len(cat_bar)] == cat_bar
message(4, 0)
show(False)
message(3, 0x21)
show(False)
message(3, 0)
show(True)
assert screen[: len(cat_bar)] == cat_bar

for index in range(2, 6):
    select(index)
    show(False)
    draws.clear()
    show(False)
    assert not draws  # No status-band LCD traffic during native playback.
    call(0x0805B282, 0, 0, 320, 172, pixels)
    assert draws[-1] == (0, 0, 320, 172)
    message(3, 0x11)
    show(True)
    assert screen[: len(cat_bar)] == cat_bar
    message(3, 0)
    show(False)
    assert screen == b"\x55" * len(screen)
    message(4, 1)
    show(True)
    message(4, 1)  # wake replay
    show(True)
    call(0x0805B282, 0, 0, 320, 172, pixels)
    assert draws[-1] == (0, 20, 320, 152)
    write(slot + 1, b"\x01")
    call(0x0805AC1A, 0, 0, 320, 172, pixels)
    assert draws[-1] == (0, 0, 320, 172)
    write(slot + 1, b"\0")
    message(3, 0x11)
    show(True)
    assert screen[: len(cat_bar)] == cat_bar
    message(3, 0)
    show(False)
    assert screen == b"\x55" * len(screen)
    message(4, 0)
    show(True)
    select(2 + (index - 1) % 4, gif=False)
    show(False)
    message(3, 0x11)
    show(True)
    invalidations.clear()
    now += 11001
    show(False)
    assert invalidations == [0x20004500]
    call(0x0807AD3C, 0, 0, 320, 172, pixels)
    assert draws[-1] == (0, 0, 320, 172)
    assert not blocks
select(1, gif=False)
show(True)  # Preserve the stock system page's original default.
select(2, cat=True)
show(True)
assert screen[: len(cat_bar)] == cat_bar
print(
    "IPS status bar passed: cat, MENU, all GIF and image slots, toggle, replay, exit and timeout."
)
