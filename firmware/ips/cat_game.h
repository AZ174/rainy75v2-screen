/* SPDX-License-Identifier: MIT */
#ifndef CAT_GAME_H
#define CAT_GAME_H
#include "native_ui.h"

#define CAT_REPORT_SIZE 20
#define CAT_FN_KEY 401u
#define CAT_STROKE_BUCKETS 101u
#define CAT_RATE_BUCKET_MS 500u
#define CAT_RATE_BUCKETS 120u
#define CAT_REBOUND_MS 96u
#define CAT_IDLE_FIRST_MS 2800u
#define CAT_IDLE_INTERVAL_MS 3200u
#define CAT_BLINK_MS 130u
#define CAT_HEART_MS 1152u

typedef struct {
    u32 stamp, released;
    u16 code;
    u8 active, held, pending, release_drawn, rebound_first;
} CatPaw;

typedef struct {
    u32 total, streak, best, last_at, activity_at, first_at, next_idle;
    u32 face_at, star_at, blink_at, wink_at, ear_at, bucket_tick;
    u32 counter;
    u16 last, speed, history[8], strokes[CAT_STROKE_BUCKETS], order[161];
    u8 shifts[8], history_len, last_shift, has_activity, has_typed, bucket_valid;
    u8 face, blink, wink, star, ear, idle_count, caps, bridge, last_space_side;
    u8 report[CAT_REPORT_SIZE], fn;
    CatPaw paws[2];
    u32 rate_tick, rate;
    u16 rate_presses[CAT_RATE_BUCKETS];
} CatGame;

extern CatGame cat;
unsigned cat_side(u16 code);
void cat_key(u16 code, unsigned down, unsigned shift, u32 now);
void cat_apply_report(const u8 *report, unsigned fn, unsigned caps, u32 now);
void cat_update(u32 now);
void cat_preview_tap(u16 code, unsigned shift, u32 now);
unsigned cat_after_frame(u32 now);
void cat_init(u32 now);
unsigned cat_sleeping(u32 now);
#endif

