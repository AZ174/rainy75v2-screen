// SPDX-License-Identifier: MIT
// Offline regression tests for the GIF codec. No device access.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {
  SCREEN_WIDTH,
  SCREEN_HEIGHT,
  decodeGif,
  decodeGifToFrames,
  buildAnimation,
  encodeGif,
  scaleRgba,
  resampleFrames,
  decimateFrames,
  markerSafePalette,
  gifSummary,
} from '../web/gif-codec.mjs';

const root = new URL('../', import.meta.url);

function solidFrame(rgb, delayMs = 100) {
  const rgba = new Uint8ClampedArray(SCREEN_WIDTH * SCREEN_HEIGHT * 4);
  for (let at = 0; at < rgba.length; at += 4) {
    rgba[at] = rgb[0];
    rgba[at + 1] = rgb[1];
    rgba[at + 2] = rgb[2];
    rgba[at + 3] = 255;
  }
  return {rgba, delayMs};
}

function gradientFrame(seed, delayMs = 80) {
  const rgba = new Uint8ClampedArray(SCREEN_WIDTH * SCREEN_HEIGHT * 4);
  for (let y = 0; y < SCREEN_HEIGHT; y++) {
    for (let x = 0; x < SCREEN_WIDTH; x++) {
      const at = (y * SCREEN_WIDTH + x) * 4;
      rgba[at] = (x * 255 / SCREEN_WIDTH + seed * 7) & 255;
      rgba[at + 1] = (y * 255 / SCREEN_HEIGHT) & 255;
      rgba[at + 2] = ((x + y) * 2 + seed * 11) & 255;
      rgba[at + 3] = 255;
    }
  }
  return {rgba, delayMs};
}

function parseGifStructure(bytes) {
  const signature = String.fromCharCode(...bytes.subarray(0, 6));
  const width = bytes[6] | (bytes[7] << 8);
  const height = bytes[8] | (bytes[9] << 8);
  const packed = bytes[10];
  const gctSize = packed & 0x80 ? 2 << (packed & 7) : 0;
  let pos = 13 + gctSize * 3;
  let loop = null;
  let pending = null;
  const frames = [];
  while (pos < bytes.length) {
    const block = bytes[pos++];
    if (block === 0x3b) break;
    if (block === 0x21) {
      const label = bytes[pos++];
      if (label === 0xf9) {
        const size = bytes[pos++];
        const packedGce = bytes[pos];
        const delay = bytes[pos + 1] | (bytes[pos + 2] << 8);
        pos += size;
        pos++; // terminator
        pending = {packed: packedGce, delay, disposal: (packedGce >> 2) & 7, transparent: !!(packedGce & 1)};
      } else if (label === 0xff) {
        const size = bytes[pos++];
        const app = String.fromCharCode(...bytes.subarray(pos, pos + size));
        pos += size;
        const data = [];
        while (bytes[pos] !== 0) {
          const length = bytes[pos++];
          for (let i = 0; i < length; i++) data.push(bytes[pos++]);
        }
        pos++;
        if (app.startsWith('NETSCAPE') && data.length >= 3) loop = data[1] | (data[2] << 8);
      } else {
        const size = bytes[pos++];
        pos += size;
        while (bytes[pos] !== 0) pos += bytes[pos] + 1;
        pos++;
      }
      continue;
    }
    if (block === 0x2c) {
      const left = bytes[pos] | (bytes[pos + 1] << 8);
      const top = bytes[pos + 2] | (bytes[pos + 3] << 8);
      const fw = bytes[pos + 4] | (bytes[pos + 5] << 8);
      const fh = bytes[pos + 6] | (bytes[pos + 7] << 8);
      const flags = bytes[pos + 8];
      pos += 9;
      if (flags & 0x80) pos += (2 << (flags & 7)) * 3;
      pos++; // LZW minimum code size
      while (bytes[pos] !== 0) pos += bytes[pos] + 1;
      pos++;
      frames.push({left, top, width: fw, height: fh, interlace: !!(flags & 0x40), ...pending});
      pending = null;
      continue;
    }
    break;
  }
  return {signature, width, height, gctSize, loop, frames};
}

test('the shipped S1.GIF has the expected dimensions, loop and cat marker', async () => {
  const bytes = new Uint8Array(await readFile(new URL('images/link-screen/S1.GIF', root)));
  const summary = gifSummary(bytes);
  assert.equal(summary.valid, true);
  assert.equal(summary.width, SCREEN_WIDTH);
  assert.equal(summary.height, SCREEN_HEIGHT);
  assert.equal(summary.frames, 1);
  assert.equal(summary.durationMs, 25000);
  const decoded = decodeGifToFrames(bytes, {fit: 'contain', background: [0, 0, 0]});
  assert.equal(decoded.sourceWidth, SCREEN_WIDTH);
  assert.equal(decoded.sourceHeight, SCREEN_HEIGHT);
  assert.equal(decoded.frames.length, 1);
  const palette = bytes.subarray(13 + 250 * 3, 13 + 254 * 3);
  assert.deepEqual(Array.from(palette), [255, 0, 255, 0, 255, 0, 255, 255, 0, 0, 0, 255]);
});

test('a generated animation is a full-frame, interlaced, opaque GIF89a', () => {
  const frames = [];
  for (let i = 0; i < 12; i++) frames.push(gradientFrame(i));
  const built = buildAnimation(frames, {fps: 15, colors: 64, dither: false, budgetBytes: 2 * 1024 * 1024});
  assert.equal(built.fits, true);
  assert.ok(built.gif.length > 0);
  const parsed = parseGifStructure(built.gif);
  assert.equal(parsed.signature, 'GIF89a');
  assert.equal(parsed.width, SCREEN_WIDTH);
  assert.equal(parsed.height, SCREEN_HEIGHT);
  assert.equal(parsed.gctSize, 256);
  assert.equal(parsed.loop, 0);
  assert.equal(parsed.frames.length, built.frames.length);
  for (const frame of parsed.frames) {
    assert.deepEqual([frame.left, frame.top, frame.width, frame.height], [0, 0, SCREEN_WIDTH, SCREEN_HEIGHT]);
    assert.equal(frame.interlace, true);
    assert.equal(frame.disposal, 1);
    assert.equal(frame.transparent, false);
    assert.ok(frame.delay >= 2);
  }
  const summary = gifSummary(built.gif);
  assert.equal(summary.frames, parsed.frames.length);
  assert.equal(summary.width, SCREEN_WIDTH);
  assert.equal(summary.height, SCREEN_HEIGHT);
});

test('the encoder and decoder round-trip exact indexed pixels', () => {
  const palette = new Uint8Array(768);
  for (let i = 0; i < 256; i++) {
    palette[i * 3] = i;
    palette[i * 3 + 1] = (i * 37) & 255;
    palette[i * 3 + 2] = (i * 91) & 255;
  }
  const indices = new Uint8Array(SCREEN_WIDTH * SCREEN_HEIGHT);
  for (let y = 0; y < SCREEN_HEIGHT; y++) {
    for (let x = 0; x < SCREEN_WIDTH; x++) indices[y * SCREEN_WIDTH + x] = (x * 7 + y * 13) & 255;
  }
  const gif = encodeGif([indices], palette, [50]);
  let decoded = null;
  decodeGif(gif, (canvas) => {
    decoded = new Uint8ClampedArray(canvas);
  });
  assert.ok(decoded);
  for (let y = 0; y < SCREEN_HEIGHT; y++) {
    for (let x = 0; x < SCREEN_WIDTH; x++) {
      const pixel = y * SCREEN_WIDTH + x;
      const at = pixel * 4;
      const index = indices[pixel];
      assert.deepEqual(
        [decoded[at], decoded[at + 1], decoded[at + 2], decoded[at + 3]],
        [palette[index * 3], palette[index * 3 + 1], palette[index * 3 + 2], 255],
      );
    }
  }
});

test('the cat marker palette is never written to a custom GIF', () => {
  const palette = Array.from({length: 256}, (_, i) => [i, (i * 3) & 255, (i * 7) & 255]);
  palette[250] = [255, 0, 255];
  palette[251] = [0, 255, 0];
  palette[252] = [255, 255, 0];
  palette[253] = [0, 0, 255];
  const safe = markerSafePalette(palette);
  assert.equal(safe.length, 768);
  assert.notDeepEqual(Array.from(safe.subarray(250 * 3, 254 * 3)), [255, 0, 255, 0, 255, 0, 255, 255, 0, 0, 0, 255]);
});

test('scaling fills letterbox pixels with the chosen background', () => {
  const source = new Uint8ClampedArray([255, 0, 0, 255, 0, 0, 255, 255]); // 2x1 red, blue
  const out = scaleRgba(source, 2, 1, 4, 4, 'contain', [10, 20, 30]);
  assert.equal(out.length, 4 * 4 * 4);
  const pixel = (x, y) => Array.from(out.subarray((y * 4 + x) * 4, (y * 4 + x) * 4 + 4));
  assert.deepEqual(pixel(0, 0), [10, 20, 30, 255]);
  assert.deepEqual(pixel(3, 3), [10, 20, 30, 255]);
  assert.deepEqual(pixel(0, 1), [255, 0, 0, 255]);
  assert.deepEqual(pixel(3, 2), [0, 0, 255, 255]);
  const transparent = new Uint8ClampedArray([0, 0, 0, 0]);
  const filled = scaleRgba(transparent, 1, 1, 2, 2, 'stretch', [7, 8, 9]);
  assert.deepEqual(Array.from(filled.subarray(0, 4)), [7, 8, 9, 255]);
});

test('resampling and decimation preserve the animation duration', () => {
  const frames = Array.from({length: 10}, (_, i) => solidFrame([i * 10, 0, 0], 100));
  const resampled = resampleFrames(frames, 5);
  assert.equal(resampled.frames.length, 5);
  assert.ok(Math.abs(resampled.durationMs - 1000) < 1);
  const staticFrame = resampleFrames([solidFrame([1, 2, 3], 1000)], 15);
  assert.equal(staticFrame.frames.length, 1);
  assert.ok(Math.abs(staticFrame.frames[0].delayMs - 1000) < 1);
  const decimated = decimateFrames(resampled.frames, 2);
  assert.equal(decimated.length, 2);
  assert.ok(Math.abs(decimated.reduce((sum, frame) => sum + frame.delayMs, 0) - 1000) < 1);
});

test('buildAnimation shrinks the file to the requested budget', () => {
  const frames = [];
  for (let i = 0; i < 40; i++) frames.push(gradientFrame(i));
  const built = buildAnimation(frames, {fps: 15, colors: 128, dither: false, budgetBytes: 120 * 1024});
  assert.ok(built.gif.length <= 120 * 1024, `expected <= 120 KiB, got ${built.gif.length}`);
  assert.ok(built.frames.length >= 1);
  assert.ok(built.frames.length < 40);
  assert.equal(built.decimated, true);
  const summary = gifSummary(built.gif);
  assert.equal(summary.frames, built.frames.length);
});


test('the GIF budget reduces palette detail before dropping animation frames', () => {
  const frames = Array.from({length: 48}, (_, index) => gradientFrame(index, 50));
  const built = buildAnimation(frames, {fps: 20, colors: 256, budgetBytes: 384 * 1024});
  assert.ok(built.fits);
  assert.equal(built.decimated, false);
  assert.ok(built.colorCount < 256);
  const summary = gifSummary(built.gif);
  assert.equal(summary.frames, 48);
  assert.equal(summary.durationMs, 2400);
  assert.equal(built.encodedFps, 20);
});

test('identical adjacent frames share a hold and centisecond rounding preserves the loop time', () => {
  const sequence = [
    solidFrame([255, 0, 0], 33),
    solidFrame([255, 0, 0], 33),
    solidFrame([0, 255, 0], 33),
    solidFrame([0, 0, 255], 33),
  ];
  const built = buildAnimation(sequence, {fps: 50});
  assert.equal(built.decimated, false);
  assert.deepEqual(built.frames.map(frame => frame.delayMs), [80, 20, 30]);
  assert.equal(gifSummary(built.gif).durationMs, 130);
});


test('source-rate mode preserves a variable frame cadence and rates above 20 fps', () => {
  const source = [20, 20, 30, 20, 40, 20].map((delay, index) =>
    solidFrame([40 * index, 0, 0], delay));
  const built = buildAnimation(source, {fps: 0});
  assert.equal(built.decimated, false);
  assert.deepEqual(built.frames.map(frame => frame.delayMs), source.map(frame => frame.delayMs));
  const summary = gifSummary(built.gif);
  assert.equal(summary.frames, 6);
  assert.equal(summary.durationMs, 150);
  assert.equal(built.encodedFps, 40);
});
