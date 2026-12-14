"""Run the 0.89 image in Unicorn 2.1.4 without connecting a keyboard.

Execute both stock service paths, the key handler, and parts of the native
workers. Stub hardware-facing calls. Interpret WCH byte and bit operations
that the standard RV32 emulator does not implement.
"""

# SPDX-License-Identifier: MIT
import struct
from pathlib import Path
from unicorn import Uc, UC_ARCH_RISCV, UC_MODE_RISCV32, UC_HOOK_CODE
from unicorn.riscv_const import (
    UC_RISCV_REG_A0,
    UC_RISCV_REG_A1,
    UC_RISCV_REG_A2,
    UC_RISCV_REG_A3,
    UC_RISCV_REG_GP,
    UC_RISCV_REG_PC,
    UC_RISCV_REG_RA,
    UC_RISCV_REG_S0,
    UC_RISCV_REG_S1,
    UC_RISCV_REG_S4,
    UC_RISCV_REG_SP,
    UC_RISCV_REG_X0,
)

root = Path(__file__).resolve().parents[1]
build = root / "images/main-089-link"
main = (build / "rainy75v2-main-089-link.bin").read_bytes()
u = Uc(UC_ARCH_RISCV, UC_MODE_RISCV32)
u.mem_map(0, 0x4E000)
u.mem_map(0x20000000, 0x20000)
u.mem_map(0xE000E000, 0x1000)
u.mem_write(0x2000, main)
u.mem_write(0x20000000, main[4:0x106B4])
gp = 0x200120B0
runtime = 0x1FFFDFFC

frames = []
native_calls = []
native_transport = []
clock = 100


def set_word(a, k):
    u.mem_write(a, struct.pack("<I", k))


def get_byte(a):
    return u.mem_read(a, 1)[0]


def ret():
    u.reg_write(UC_RISCV_REG_PC, u.reg_read(UC_RISCV_REG_RA))


def jump(pc, size):
    u.reg_write(UC_RISCV_REG_PC, pc + size)


worker_end = 0x1000


def hook(emu, pc, size, unused):
    def read(n):
        return u.reg_read(UC_RISCV_REG_X0 + n)

    def write(n, value):
        u.reg_write(UC_RISCV_REG_X0 + n, value & 0xFFFFFFFF)

    if pc in (0x200056BC, 0x20006E66):
        native_calls.append(pc)
        write(10, 0x0A89)
        ret()
    elif pc == runtime + 0x8102:
        write(10, clock)
        ret()
    elif pc == runtime + 0xAB74:
        native_transport.append((read(10), read(11)))
        if getattr(run, "worker", False):
            u.reg_write(UC_RISCV_REG_PC, worker_end)
        else:
            ret()
    elif pc == 0x134B2:
        native_transport.append(("usb",))
        ret()
    elif pc == 0x200010EA:
        frames.append(bytes(u.mem_read(read(10), read(11))))
        ret()
    elif pc in [runtime + x for x in (0xAB26, 0xAB5C, 0xFB78)] or pc in (
        0x21D4A,
        0x21D32,
    ):
        ret()
    elif (
        runtime + 0x58D8 <= pc < runtime + 0x5942
        or runtime + 0x4BE8 <= pc < runtime + 0x54BC
        or runtime + 0xACD2 <= pc < runtime + 0xAD0E
        or runtime + 0x76C0 <= pc < runtime + 0x7950
        or runtime + 0xB174 <= pc < runtime + 0xB18C
    ):
        v = int.from_bytes(u.mem_read(pc, size), "little")
        if size == 2:
            k = v & 0xE003
            if k in (0x2000, 0x2002, 0xA000, 0xA002):
                a = 8 + ((v >> 7) & 7)
                b = 8 + ((v >> 2) & 7)
                n = 2 if k & 2 else 1
                offs = (
                    (((v >> 10) & 7) << 3) | (((v >> 5) & 3) << 1)
                    if k & 2
                    else (
                        ((v >> 12) & 1) | (((v >> 10) & 3) << 3) | ((v >> 5) & 3) << 1
                    )
                )
                if k & 0x8000:
                    u.mem_write(read(a) + offs, read(b).to_bytes(4, "little")[:n])
                else:
                    write(b, int.from_bytes(u.mem_read(read(a) + offs, n), "little"))
                jump(pc, 2)
        elif size == 4:
            rd = (v >> 7) & 31
            a = (v >> 15) & 31
            b = (v >> 20) & 31
            if v & 0xFE00707F == 0x08004033:
                write(rd, read(a) & 65535)
                jump(pc, 4)
            elif v & 0xFFF0707F == 0x60501013:
                x = read(a) & 255
                write(rd, (x ^ 128) - 128)
                jump(pc, 4)
            elif v & 0xFE00707F == 0x28001033:
                write(rd, read(a) | (1 << (read(b) & 31)))
                jump(pc, 4)
            elif v & 0xFE00707F in (0x20002033, 0x20004033, 0x20006033):
                write(rd, (read(a) << ((v >> 13) & 3)) + read(b))
                jump(pc, 4)


u.hook_add(UC_HOOK_CODE, hook)


def run(start, end):
    u.reg_write(UC_RISCV_REG_SP, 0x2001FF00)
    try:
        u.emu_start(start, end, count=2000)
    except Exception as exc:
        pc = u.reg_read(UC_RISCV_REG_PC)
        raise RuntimeError(f"PC {pc:#x}, bytes {u.mem_read(pc, 4).hex()}") from exc
    assert u.reg_read(UC_RISCV_REG_PC) == end, (
        hex(start),
        hex(u.reg_read(UC_RISCV_REG_PC)),
    )


def tick(call=0xE17E):
    at = call + runtime if call == 0xE17E else call
    native_calls.clear()
    run(at, at + (8 if call == 0xE17E else 16))
    assert (
        native_calls == [0x200056BC, 0x20006E66]
        and u.reg_read(UC_RISCV_REG_A0) == 0xA89
    )


def led(locked):
    u.reg_write(UC_RISCV_REG_S4, 2 if locked else 0)
    run(runtime + 0xCE50, runtime + 0xCE76)
    assert get_byte(gp - 0x47C) & 2 == (2 if locked else 0)


def expected(op, value):
    return bytes([0xBE, 0x1C, 8, 0x52, 0x37, op, value, 0xED])


# Verify the patched CRT zero-fill start and initialized data boundary.
run(0x126B4, 0x126BC)
assert u.reg_read(UC_RISCV_REG_GP) == gp
run(runtime + 0x2184, runtime + 0x2198)
assert u.reg_read(UC_RISCV_REG_A0) == 0x4BC74
assert u.reg_read(UC_RISCV_REG_A1) == 0x200106B0
u.mem_write(0x200106B0, main[0x49C74:0x4B1AC])
assert u.reg_read(UC_RISCV_REG_A2) == 0x20011BE8
run(runtime + 0x21AC, runtime + 0x21B0)
assert u.reg_read(UC_RISCV_REG_A0) == 0x20011BE8
# The native worker releases its initial 0xff guard on the first idle scan.
assert get_byte(gp - 0x7F0) == 255
run(runtime + 0x76FE, runtime + 0x7710)
assert get_byte(gp - 0x7F0) == 0
set_word(gp + 0x370, 1)  # native 2.4G mode selector
set_word(gp + 0x3C0, 1)
set_word(gp - 0x680, 1)
tick()
assert frames == [expected(1, 0), expected(5, 0)], frames
frames.clear()
led(1)
tick(0x27264)
assert frames.pop() == expected(1, 1)
tick()
assert not frames
led(0)
tick()
assert frames.pop() == expected(1, 0)
print(
    "Stock 2.4G LED receiver + both patched service callsites notify on and off with no keys."
)
key0 = 0x20013924
mapping = 0x2001E000
hid_q = 0x200138B3
consumer = gp - 0x2E8
keys = {
    "up": 82,
    "down": 81,
    "right": 79,
    "left": 80,
    "ordinary_q": 20,
    "rctrl": -4,
    "a": 4,
    "s": 22,
}
stock = (root / "factory" / "main-0.89.bin").read_bytes()
physical = {
    v: i for i, v in enumerate(struct.unpack_from("<82h", stock, 0x48644 - 0x2000))
}
assert [physical[keys[n]] + 1 for n in ("up", "down", "right", "left")] == [
    72,
    80,
    81,
    79,
]


def press(letter, fn=1, stage=1, mapped=None):
    key = key0 + physical[keys[letter]] * 28
    set_word(gp - 0x33C, fn)
    # Run the real scan loop starting with one active physical key.
    # Its object holds the active layer, per-layer filter and keymap pointer.
    set_word(gp - 0x350, 1)
    u.mem_write(0x2001366C, bytes([physical[keys[letter]]]))
    u.mem_write(key, bytes([1, stage, fn]))
    u.mem_write(key + 8 + fn, b"\xff")
    set_word(key + 20, mapping - 2 * fn)
    u.mem_write(mapping, struct.pack("<h", keys[letter] if mapped is None else mapped))
    u.reg_write(UC_RISCV_REG_A3, 1)
    run(0x58D8 + runtime, 0x5942 + runtime)


def release(letter):
    key = key0 + physical[keys[letter]] * 28
    u.mem_write(key, bytes(2))
    tick()


def check_frame(value):
    tick()
    assert frames == [expected(3, value)], (value, frames)
    frames.clear()


def tap(letter, value, mapped=None):
    u.mem_write(hid_q - 3, bytes(17))
    press(letter, mapped=mapped)
    assert bytes(u.mem_read(hid_q - 3, 17)) == bytes(17), letter
    check_frame(value)
    release(letter)


for arrow, usage in list(keys.items())[:4]:
    for layer in (0,) if arrow == "right" else (0, 1):
        offset = hid_q - 3 + 1 + usage // 8
        u.mem_write(offset, bytes(1))
        press(arrow, fn=layer)
        assert get_byte(offset) & (1 << (usage & 7)), (arrow, layer)
        release(arrow)
assert not frames
press("ordinary_q")
assert get_byte(hid_q) & 0x10 and not frames
release("ordinary_q")
tap("right", 0x11)
tap("right", 0x60)
tap("up", 0x61)
tap("down", 0x62)
tap("right", 0x63)
tap("left", 0x11)
tap("down", 0x21)
u.mem_write(0x20018DE8, b"\x05")
u.mem_write(0x20018DEC, b"\x66")
tap("right", 0x72)
tap("up", 0x73)
assert get_byte(0x20018DEC) == 153
tap("down", 0x72)
assert get_byte(0x20018DEC) == 102
tap("right", 0x70)
assert get_byte(0x20018DE8) == 4
tap("right", 0x72)
assert get_byte(0x20018DE8) == 5
tap("left", 0x21)
tap("down", 0x31)
tap("right", 0x80)
tap("up", 0x81)
assert get_byte(0x20018DE8) == 9
tap("down", 0x82)
assert get_byte(0x20018DE8) == 5
tap("right", 0x83)
assert get_byte(0x20018DEB) == 60
tap("left", 0x31)
tap("down", 0x41)
tap("right", 0x90)
for letter, bit, command in [("up", 1, 1), ("down", 2, 2), ("right", 4, 3)]:
    u.mem_write(consumer, bytes(3))
    tap(letter, 0x90 + command)
    assert get_byte(consumer) == bit
press("up")
check_frame(0x91)
u.mem_write(consumer, bytes(3))
press("up", fn=0, stage=2)
assert get_byte(consumer) == 1 and get_byte(hid_q) == 0
release("up")
tap("left", 0x41)
tap("down", 0x51)
tap("right", 0xA0)
for letter, bit, command in [("up", 32, 1), ("down", 64, 2), ("right", 8, 3)]:
    u.mem_write(consumer, bytes(3))
    tap(letter, 0xA0 + command)
    assert get_byte(consumer) == bit
tap("left", 0x51)
tap("up", 0x41)
tap("left", 0)
tap("right", 0x11, mapped=1000)
set_word(gp - 0x2C8, 10240)
check_frame(0)
print(
    "Full menu: lighting, screen and media pages, physical HID suppression, stock direction reports, held consumer reports, actual RGB writes, and timeout."
)

assert physical[-4] + 1 == 78
press("rctrl", fn=0)
assert not frames
release("rctrl")
press("rctrl", fn=1)
tick()
assert frames == [expected(4, 1)], frames
frames.clear()
press("rctrl", fn=0, stage=2)
tick()
assert not frames
release("rctrl")
press("rctrl", fn=1)
tick()
assert frames == [expected(4, 0)], frames
print(
    "Physical Fn+right Ctrl toggled exactly once per press, independent of mapped key code."
)

# The actual native Fn+A/S routes set a deferred request. Execute the stock
# commit block up to the first instruction after writing the active byte.
frames.clear()
for letter, keycode, value in [("s", 0x160, 1), ("a", 0x15F, 0)]:
    before = get_byte(gp + 0x5DF)
    press(letter, mapped=keycode)
    assert get_byte(gp + 0x5DF) == before
    assert int.from_bytes(u.mem_read(gp - 0x3E4, 4), "little") == value
    tick()
    assert not frames
    run(runtime + 0xACD2, runtime + 0xAD0E)
    assert get_byte(gp + 0x5DF) == value
    tick()
    assert frames == [expected(5, value)], frames
    frames.clear()
    release(letter)
set_word(gp - 0x680, 0)
tick()
assert not frames
set_word(gp - 0x680, 1)
tick()
assert frames == [expected(1, 0), expected(5, 0), expected(4, 0)], frames
print(
    "Native Fn+S and Fn+A notify only after firmware commits the layout. Wake resends the current mode."
)


def expect_frames(*messages):
    assert frames == list(messages), frames
    frames.clear()


frames.clear()
for mac in (0, 1):
    set_word(gp - 0x680, 0)
    tick()
    expect_frames()
    u.mem_write(gp + 0x5DF, bytes([mac]))
    set_word(gp - 0x2C8, 1000)
    set_word(gp - 0x680, 1)
    tick()
    expect_frames(expected(1, 0), expected(5, mac), expected(4, 0))

    # The first boundary is just 24 ticks after wake; it consumes one slot
    # without transmitting. An intervening menu event must preserve retries.
    set_word(gp - 0x2C8, 1024)
    tick()
    expect_frames()
    set_word(gp - 0x2C8, 1130)
    tap("right", 0x11)
    set_word(gp - 0x2C8, 2048)
    tick()
    expect_frames(expected(5, mac))
    set_word(gp - 0x2C8, 3072)
    tick()
    expect_frames(expected(5, mac))
    tap("left", 0)
    for stamp in (
        4096,
        5120,
        6144,
        7168,
        8192,
        9216,
        10000,
        65536,
        65536 + 1024,
        65536 + 2048,
    ):
        set_word(gp - 0x2C8, stamp)
        tick()
        expect_frames()

    # A real later configuration change produces a single frame, not a burst.
    u.mem_write(gp + 0x5DF, bytes([1 - mac]))
    tick()
    expect_frames(expected(5, 1 - mac))
    for stamp in (65536 + 3072, 65536 + 4096):
        set_word(gp - 0x2C8, stamp)
        tick()
        expect_frames()
print(
    "WIN and Mac both sent once on wake and retried exactly twice; no stable-state repeats or change-triggered bursts."
)

set_word(gp - 0x7F0, 0)
set_word(gp - 0x10, 1)
set_word(gp + 0x370, 2)
u.mem_write(gp + 0x5DF, b"\0")
tick()
frames.clear()
tap("right", 0x11)
tap("up", 0xC1)
tap("up", 0xB1)
tap("right", 0xD0)
tap("down", 0xD1)
assert int.from_bytes(u.mem_read(gp - 0x3E4, 4), "little") == 0
assert get_byte(gp + 0x5DF) == 0
tap("right", 0xD1)
assert int.from_bytes(u.mem_read(gp - 0x3E4, 4), "little") == 1
assert get_byte(gp + 0x5DF) == 0
run(runtime + 0xACD2, runtime + 0xAD0E)
tick()
expect_frames(expected(5, 1))
tap("up", 0xD0)
tap("right", 0xD0)
assert int.from_bytes(u.mem_read(gp - 0x3E4, 4), "little") == 0
run(runtime + 0xACD2, runtime + 0xAD0E)
tick()
expect_frames(expected(5, 0))
tap("left", 0xB1)
tap("down", 0xC1)
tap("right", 0xE0)
# USB uses the native cable check, and an already-USB selection is a no-op.
native_transport.clear()
tap("right", 0xE0)
assert not native_transport
for slot in (1, 2, 3, 4):
    tap("down", 0xE0 + slot)
    assert int.from_bytes(u.mem_read(gp - 0x7F0, 4), "little") == 0
    tap("right", 0xE0 + slot)
    pending = int.from_bytes(u.mem_read(gp - 0x7F0, 4), "little")
    assert pending == (6 if slot == 1 else 5), (slot, pending)
    if slot >= 2:
        assert int.from_bytes(u.mem_read(gp - 0x3E0, 4), "little") == slot - 2
        set_word(gp + 0x370, 0)
        u.mem_write(gp + 0x5E0, bytes([(slot - 1) % 3]))
        u.reg_write(UC_RISCV_REG_S0, gp - 0x7F0)
        u.reg_write(UC_RISCV_REG_S1, gp + 0x370)
        run.worker = True
        run(runtime + 0x7802, worker_end)
        run.worker = False
        assert native_transport.pop() == (100, 4)
        run(runtime + 0xB174, runtime + 0xB18C)
        assert get_byte(gp + 0x5FE) == slot - 2
    else:
        u.reg_write(UC_RISCV_REG_S0, gp - 0x7F0)
        u.reg_write(UC_RISCV_REG_S1, gp + 0x370)
        run.worker = True
        run(runtime + 0x7924, worker_end)
        run.worker = False
        assert native_transport.pop() == (100, 6)
    run(runtime + 0x76FE, runtime + 0x7710)
    assert get_byte(gp - 0x7F0) == 0
tap("down", 0xE0)
set_word(gp - 0x10, 0)
tap("right", 0xE0)
assert not native_transport
set_word(gp - 0x10, 1)
tap("right", 0xE0)
assert native_transport.pop() == ("usb",)
tap("left", 0xC1)
tap("right", 0xE4)  # Active Bluetooth slot is preselected.
tap("left", 0xC1)
tap("down", 0x11)
tap("left", 0)
print(
    "Menu executes official WIN/Mac commit, native BT selection/worker for all three channels, 2.4G worker and USB cable guard. Navigation sends no host keys."
)
