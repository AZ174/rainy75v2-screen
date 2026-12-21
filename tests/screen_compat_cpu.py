"""Replay WOBHub IPS commands against the actual display images, without USB.

Run after screen_bar_cpu sets up an active, cached S1. Execute the stock 0.02
dispatcher and its CRC/state machine. Stub the filesystem, UART and LVGL only.
"""
# SPDX-License-Identifier: MIT
from binascii import crc_hqx
from screen_bar_cpu import (
    cpu, folder, reg, write, word, call, query, reply, blocks, show, select,
    message, packet, draws, UC_ARM_REG_R0, UC_ARM_REG_PC, UC_ARM_REG_LR,
    UC_HOOK_CODE,
)

dispatch = 0x0805B5B8
active = 0x20000C10
space = 1024
fs = 0x20006000
write(fs, b"\x01")
word(fs + 4, 4 * 1024 * 1024)
write(active + 3, b"\x01")
cpu.mem_map(0x1FFFF000, 4096)
write(0x1FFFF7E0, b"\0\x04")
write(0x1FFFF7F3, b"\x0d")
written = bytearray()
routed = []


def stock(uc, addr, size, data):
    a, b, c, d = (reg(UC_ARM_REG_R0 + i) for i in range(4))
    result = 0
    if addr == 0x80596AC:
        routed.append(bytes(cpu.mem_read(a, b)))
        return  # run the original function
    if addr == 0x805B606:
        reply.extend(cpu.mem_read(a, b))
    elif addr in (0x803A278, 0x803B546):
        result = fs
    elif addr == 0x80594C0:
        result = space
    elif addr == 0x803A27C:
        result = 0x20007000
    elif addr == 0x803CE38:
        written.extend(cpu.mem_read(b, c))
        word(d, c)
    elif addr == 0x803D588:
        write(b + 9, b"\0")  # end of directory
    uc.reg_write(UC_ARM_REG_R0, result)
    uc.reg_write(UC_ARM_REG_PC, reg(UC_ARM_REG_LR))


for addr in (
    0x80596AC, 0x805B606, 0x803A278, 0x803B546, 0x80594C0, 0x80594F0,
    0x803A27C, 0x803CE38, 0x803DD04, 0x803D664, 0x803E0C8, 0x803D1D0,
    0x803D588, 0x803D556, 0x805A740, 0x805A75E, 0x805A842, 0x805A8C8,
    0x805A8F4, 0x805ADBA, 0x802DCA8,
):
    cpu.hook_add(UC_HOOK_CODE, stock, begin=addr, end=addr)


def send(sub, arg=0, payload=b"", statuses=(0,), corrupt=False):
    body = bytes([sub]) + arg.to_bytes(2, "little") + b"\0\0" + payload
    frame = (bytes([190, 26, len(body) + 6]) + body +
             (sum(body) ^ int(corrupt)).to_bytes(2, "little") + b"\xed")
    write(packet, frame)
    reply.clear()
    routed.clear()
    call(dispatch, packet, len(frame))
    assert routed == [frame], (sub, routed, reply)
    assert len(reply) == 8 and reply[:4] == [190, 26, 8, sub] and reply[7] == 237, reply
    assert reply[4] in statuses, reply


def field(index, value):
    reply.clear()
    query(index)
    assert reply == [190, 26, 8, 13, 176 + index, value & 255, value >> 8, 237], reply


def transaction(cat, extension):
    global space
    field(14, 1024)
    field(15, 13)
    field(13, 0x4341 if cat else 0)
    if cat:
        field(18, 0x4367)
        field(7, 1)
        assert blocks
    send(0, statuses=(7,))
    send(10, statuses=(0, 7))
    send(11, statuses=(0, 5, 7))
    data = bytes(range(232)) + b"tail"
    crc = crc_hqx(data, 65535).to_bytes(2, "little")
    meta = b"S2      " + extension + len(data).to_bytes(4, "little") + crc
    send(1, payload=meta, corrupt=True, statuses=(1,))
    if cat:
        field(7, 1)
        assert blocks
    space = 0
    send(1, payload=meta, statuses=(4,))
    assert not cpu.mem_read(active, 1)[0]
    space = 1024
    if cat:
        show(True)
        field(7, 1)
        message(3, 0x11)
        show(True)
    send(1, payload=meta)
    assert cpu.mem_read(active, 1)[0] == 1
    if cat:
        assert not blocks
        field(7, 0)
        draws.clear()
        call(0x0807A73E)
        call(0x0807A760)
        assert not draws and not blocks
    send(4)
    assert not cpu.mem_read(active, 1)[0]
    if cat:
        show(True)
        field(7, 1)
    send(1, payload=meta)
    written.clear()
    send(2, payload=data[:232])
    send(2, 1, data[232:])
    send(3, payload=crc)
    assert written == data and not cpu.mem_read(active, 1)[0]
    if cat:
        select(3)
        show(False)
        select(2, cat=True)
        show(True)
    send(12, 2)
    if cat:
        show(True)
        field(7, 1)


transaction(True, b"GIF")
transaction(True, b"BIN")
probe = folder.parent / "probe-screen" / "rainy75v2-ips-probe.bin"
cpu.mem_write(0x08004000, probe.read_bytes())
cpu.ctl_flush_tb()
transaction(False, b"GIF")
transaction(False, b"BIN")
print("IPS stock routing passed for 4367 and probe: reads, full media, abort, upload, delete.")
