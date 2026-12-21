/* SPDX-License-Identifier: MIT
 * Factory 0.02 plus read-only identification. No display, FS or input hooks. */
typedef unsigned char uint8_t;
typedef unsigned short uint16_t;

void capacity_dispatch(const uint8_t *p, uint16_t n)
{
    if (n != 11 || p[0] != 0xbe || p[1] != 0x1a || p[2] != 11 ||
        p[3] != 13 || p[4] != 11 || p[6] || p[7] ||
        p[8] != 24 + p[5] || p[9] || p[10] != 0xed ||
        (p[5] < 13 || p[5] > 15)) {
        ((void (*)(const uint8_t *, uint16_t))0x080596adu)(p, n);
        return;
    }
    /* Field 13 = no CAT renderer; avoid a second host timeout on inspect. */
    uint16_t value = p[5] == 13 ? 0 : p[5] == 14 ? *(volatile uint16_t *)0x1ffff7e0u
                                 : *(volatile uint8_t *)0x1ffff7f3u;
    const uint8_t reply[] = {0xbe, 0x1a, 8, 13, 0xb0 + p[5],
                             (uint8_t)value, (uint8_t)(value >> 8), 0xed};
    ((void (*)(const uint8_t *, unsigned))0x0805b607u)(reply, sizeof reply);
}
