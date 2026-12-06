/* SPDX-License-Identifier: MIT */
#include "cat_game.h"

CatGame cat;

static unsigned key_index(u16 code)
{
    if (code == CAT_FN_KEY) return 160;
    if (code >= 224u && code <= 231u) return 152u + code - 224u;
    return code < 152u ? code : 0;
}

static u16 index_key(unsigned index)
{
    return index == 160u ? CAT_FN_KEY :
           index >= 152u ? (u16)(index + 72u) : (u16)index;
}

static unsigned supported(u16 code)
{
    return (code >= 4 && code <= 82) || (code >= 224 && code <= 231) || code == CAT_FN_KEY;
}

static unsigned typing_key(u16 code)
{
    return (code >= 4 && code <= 39) || (code >= 44 && code <= 56);
}

static void buckets(u32 now)
{
    u32 current = now / 100u;
    if (!cat.bucket_valid || current - cat.bucket_tick >= CAT_STROKE_BUCKETS) {
        for (unsigned i = 0; i < CAT_STROKE_BUCKETS; ++i) cat.strokes[i] = 0;
    } else {
        for (u32 i = cat.bucket_tick; i < current; ++i) {
            cat.strokes[(i + 1u) % CAT_STROKE_BUCKETS] = 0;
        }
    }
    cat.bucket_tick = current;
    cat.bucket_valid = 1;
}

static void advance_rate(u32 tick)
{
    u32 delta=tick-cat.rate_tick;
    if (tick<cat.rate_tick && cat.rate_tick-tick<CAT_RATE_BUCKETS) return;
    if (delta>=CAT_RATE_BUCKETS) {
        for (unsigned i=0;i<CAT_RATE_BUCKETS;++i) cat.rate_presses[i]=0;
        cat.rate=0;
    } else {
        while (cat.rate_tick!=tick) {
            u16 *slot=&cat.rate_presses[++cat.rate_tick%CAT_RATE_BUCKETS];
            cat.rate-=*slot;
            *slot=0;
        }
    }
    cat.rate_tick=tick;
}

static void start_paw(unsigned side, u16 code, u32 now)
{
    CatPaw *p=&cat.paws[side];
    u8 rebound=0;
    if (p->active && !p->held && !p->release_drawn &&
        p->code==code && now-p->released<CAT_REBOUND_MS) {
        rebound=p->pending?2u:1u;
    }
    *p=(CatPaw){.stamp=now,.code=code,.active=1,.held=1,.pending=1,.rebound_first=rebound};
}

static void release_paw(unsigned side, u32 now)
{
    CatPaw *paw = &cat.paws[side];
    paw->held = 0;
    paw->release_drawn = 0;
    paw->released = now;
    unsigned rank = 0, previous = 0;
    for (unsigned i = 0; i < 161; ++i) {
        if (cat.order[i] > rank && cat_side(index_key(i)) == side) {
            rank = cat.order[i];
            previous = i;
        }
    }
    if (rank) start_paw(side, index_key(previous), now);
}

static void recount_order(void)
{
    /* Counter normalization retains relative hold order after many strokes. */
    u16 old[161];
    for (unsigned i = 0; i < 161; ++i) old[i] = cat.order[i];
    cat.counter = 0;
    for (;;) {
        unsigned rank = 65536, index = 0;
        for (unsigned i = 0; i < 161; ++i) {
            if (old[i] && old[i] < rank) {
                rank = old[i];
                index = i;
            }
        }
        if (rank == 65536) return;
        old[index] = 0;
        cat.order[index] = (u16)++cat.counter;
    }
}

void cat_key(u16 code, unsigned down, unsigned shift, u32 now)
{
    if (!supported(code)) return;
    unsigned index = key_index(code);
    if (down == !!cat.order[index]) return;
    if (!down) {
        cat.order[index] = 0;
        cat.activity_at = now;
        unsigned side = cat_side(code);
        if (side < 2 && cat.paws[side].held && cat.paws[side].code == code) release_paw(side, now);
        return;
    }

    if (cat.counter == 65535u) recount_order();
    cat.order[index] = (u16)++cat.counter;
    if (code == 44) cat.last_space_side = cat.total % 2u ? 1 : 0;
    unsigned side = cat_side(code);
    if (side < 2) start_paw(side, code, now);

    cat.streak = cat.has_activity && now - cat.last_at < 2000u ? cat.streak + 1u : 1u;
    if (cat.best < cat.streak) cat.best = cat.streak;
    ++cat.total;
    u32 tick=now/CAT_RATE_BUCKET_MS;
    advance_rate(tick);
    u16 *rate_slot=&cat.rate_presses[tick%CAT_RATE_BUCKETS];
    if (*rate_slot!=65535u) {++*rate_slot;++cat.rate;}
    cat.last_at = cat.activity_at = now;
    cat.has_activity = 1;
    cat.last = code;
    cat.last_shift = (u8)shift;
    cat.wink = cat.blink = 0;
    cat.next_idle = now + CAT_IDLE_FIRST_MS;
    if (cat.streak >= 15) {
        cat.face = cat.streak >= 35 ? 3 : cat.streak >= 25 ? 2 : 1;
        cat.face_at = now;
    }
    if (cat.total <= 500 && cat.total % 100u == 0) {
        cat.star = 1; cat.star_at = now;
    }
    if (code == 44) {
        cat.ear = 1; cat.ear_at = now;
    }

    unsigned pos = cat.history_len;
    if (pos == 8) {
        for (unsigned i = 0; i < 7; ++i) {
            cat.history[i] = cat.history[i+1];
            cat.shifts[i] = cat.shifts[i+1];
        }
        pos = 7;
    } else {
        ++cat.history_len;
    }
    cat.history[pos] = code;
    cat.shifts[pos] = (u8)shift;
    if (typing_key(code)) {
        if (!cat.has_typed) {
            cat.first_at = now;
            cat.has_typed = 1;
        }
        buckets(now);
        u16 *bucket = &cat.strokes[cat.bucket_tick % CAT_STROKE_BUCKETS];
        if (*bucket != 65535u) ++*bucket;
    }
}

static unsigned report_has(const u8 *report, unsigned fn, unsigned index)
{
    if (index == 160) return fn;
    if (index >= 152) return (report[0] >> (index - 152)) & 1u;
    /* Byte zero is the USB modifier byte. Key 4 starts at bit 12. */
    unsigned at = index + 8u;
    return (report[at >> 3] >> (at & 7u)) & 1u;
}

void cat_apply_report(const u8 *report, unsigned fn, unsigned caps, u32 now)
{
    unsigned shift = (report[0] & 0x22u) != 0;
    if (!cat.bridge) {
        for (unsigned i = 0; i < 161; ++i) cat.order[i] = 0;
        for (unsigned i = 0; i < 2; ++i) cat.paws[i].active = 0;
    }
    cat.bridge = 1;
    cat.caps = (u8)caps;
    for (unsigned index = 4; index < 161; ++index) {
        if (report_has(cat.report, cat.fn, index) && !report_has(report, fn, index))
            cat_key(index_key(index), 0, shift, now);
    }
    for (unsigned index = 4; index < 161; ++index) {
        if (report_has(report, fn, index) && !report_has(cat.report, cat.fn, index))
            cat_key(index_key(index), 1, shift, now);
    }
    for (unsigned i = 0; i < CAT_REPORT_SIZE; ++i) cat.report[i] = report[i];
    cat.fn = (u8)fn;
}

void cat_preview_tap(u16 code, unsigned shift, u32 now)
{
    if (cat.bridge) return;
    if (code >= 0xfff8u) code = (u16)(224u + (code & 7u));
    cat_key(code, 1, shift, now);
    cat_key(code, 0, shift, now + 65u);
    cat.activity_at = now;
}

unsigned cat_sleeping(u32 now)
{
    return !(cat.paws[0].held || cat.paws[1].held) && now - cat.activity_at >= 30000u;
}

void cat_update(u32 now)
{
    advance_rate(now/CAT_RATE_BUCKET_MS);
    if (cat.has_activity && now - cat.last_at >= 2000u) cat.streak = 0;
    if (cat.face && now - cat.face_at >= (cat.face == 3 ? 6000u : 3000u)) cat.face = 0;
    if (cat.star && now - cat.star_at >= 1600u) cat.star = 0;
    if (cat.ear && now - cat.ear_at >= 300u) cat.ear = 0;
    if (cat.blink && now - cat.blink_at >= CAT_BLINK_MS) cat.blink = 0;
    if (cat.wink && now - cat.wink_at >= CAT_HEART_MS) cat.wink = 0;
    for (unsigned i = 0; i < 2; ++i) {
        CatPaw *p = &cat.paws[i];
        if (p->active && !p->held && !p->pending && (int)(now-p->released) >= (int)CAT_REBOUND_MS)
            p->active = 0;
    }
    if ((int)(now-cat.next_idle) >= 0 && !cat_sleeping(now)) {
        if (!cat.face && !(cat.paws[0].held || cat.paws[1].held)) {
            if (++cat.idle_count == 3) {
                cat.idle_count = 0; cat.wink = 1; cat.wink_at = now;
            } else {
                cat.blink = 1; cat.blink_at = now;
            }
            cat.next_idle = now + CAT_IDLE_INTERVAL_MS;
        } else {
            cat.next_idle = now + 2400u;
        }
    }
    buckets(now);
    u32 samples = 0;
    for (unsigned i = 0; i < 100; ++i) {
        samples += cat.strokes[(cat.bucket_tick + CAT_STROKE_BUCKETS - i) % CAT_STROKE_BUCKETS];
    }
    u32 ms = now - cat.first_at;
    if (!cat.has_typed || ms > 10000u) ms = 10000u;
    if (ms < 5000u) ms = 5000u;
    if (samples > 1000u) samples = 1000u;
    cat.speed = (u16)((samples * 12000u + ms/2u) / ms);
}

unsigned cat_after_frame(u32 now)
{
    unsigned more=0;
    for (unsigned i = 0; i < 2; ++i) {
        CatPaw *p = &cat.paws[i];
        if (!p->active) continue;
        if (!p->held && (int)(now-p->released)>=0) {
            if (p->pending) {
                p->released=now;
                more=1;
            } else {
                p->release_drawn=1;
            }
        }
        if (p->rebound_first) {
            --p->rebound_first;
            more=1;
        }
        p->pending = 0;
    }
    return more;
}

void cat_init(u32 now)
{
    u8 *data = (u8 *)&cat;
    for (unsigned i = 0; i < sizeof cat; ++i) data[i] = 0;
    cat.next_idle = now + CAT_IDLE_FIRST_MS;
    cat.activity_at = now;
}

