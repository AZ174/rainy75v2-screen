// SPDX-License-Identifier: MIT
// Browser-side GIF decoding, scaling, quantization and encoding for the
// Rainy75 V2 320x172 IPS screen.
//
// The screen firmware streams a standard 320x172 GIF from its FAT partition.
// This module accepts arbitrary GIF files, renders every frame onto the
// 320x172 canvas, and writes a conservative GIF89a that mirrors the known-good
// layout written by the vendor tool and by tools/cat_assets.py:
//   * GIF89a, 256-entry global colour table
//   * every frame covers the full 320x172 canvas
//   * interlaced image data
//   * disposal method 1, no transparency
//   * NETSCAPE2.0 loop extension
// It is dependency free so the same code can run in the browser and in Node
// regression tests.

export const SCREEN_WIDTH = 320;
export const SCREEN_HEIGHT = 172;
export const MAX_SOURCE_DIMENSION = 4096;
export const MAX_SOURCE_PIXELS = 4096 * 4096;
export const MAX_SOURCE_FRAMES = 600;
export const MAX_INPUT_BYTES = 20 * 1024 * 1024;
export const MAX_COLORS = 256;
export const DEFAULT_FPS = 20;
export const MIN_FRAME_DELAY_MS = 20;
const MAX_GIF_DELAY_MS = 655350;

const CAT_MARKERS = [255, 0, 255, 0, 255, 0, 255, 255, 0, 0, 0, 255];

function readU16(bytes, offset) {
  return bytes[offset] | (bytes[offset + 1] << 8);
}

function readU32(bytes, offset) {
  return (bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24)) >>> 0;
}

function writeU16(bytes, offset, value) {
  bytes[offset] = value & 255;
  bytes[offset + 1] = (value >>> 8) & 255;
}

function readSubBlocks(bytes, state, limit = bytes.length) {
  const chunks = [];
  let total = 0;
  while (state.pos < limit) {
    const size = bytes[state.pos++];
    if (size === 0) break;
    if (state.pos + size > limit) throw Error('GIF 数据块被截断');
    chunks.push(bytes.subarray(state.pos, state.pos + size));
    total += size;
    state.pos += size;
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}

function skipSubBlocks(bytes, state, limit = bytes.length) {
  while (state.pos < limit) {
    const size = bytes[state.pos++];
    if (size === 0) break;
    state.pos += size;
    if (state.pos > limit) throw Error('GIF 数据块被截断');
  }
}

function readPalette(bytes, state, entries) {
  const palette = new Uint8Array(entries * 3);
  if (state.pos + palette.length > bytes.length) throw Error('GIF 调色板被截断');
  palette.set(bytes.subarray(state.pos, state.pos + palette.length));
  state.pos += palette.length;
  return palette;
}

// ---------------------------------------------------------------------------
// LZW

function lzwDecode(data, minCodeSize, expectedPixels) {
  if (minCodeSize < 2 || minCodeSize > 8) throw Error('不支持的 GIF LZW 色深');
  const clearCode = 1 << minCodeSize;
  const endCode = clearCode + 1;
  let codeSize = minCodeSize + 1;
  let next = clearCode + 2;

  const prefix = new Int32Array(4096);
  const suffix = new Uint8Array(4096);
  const first = new Uint8Array(4096);
  for (let i = 0; i < clearCode; i++) first[i] = i;

  const stack = new Uint8Array(4096);
  const out = new Uint8Array(expectedPixels);
  let outPos = 0;
  let old = -1;
  let bitBuffer = 0;
  let bitCount = 0;
  let pos = 0;

  while (outPos < expectedPixels) {
    while (bitCount < codeSize) {
      if (pos >= data.length) return out;
      bitBuffer |= data[pos++] << bitCount;
      bitCount += 8;
    }
    const code = bitBuffer & ((1 << codeSize) - 1);
    bitBuffer >>>= codeSize;
    bitCount -= codeSize;

    if (code === clearCode) {
      codeSize = minCodeSize + 1;
      next = clearCode + 2;
      old = -1;
      continue;
    }
    if (code === endCode) break;
    if (old < 0) {
      if (code >= clearCode) break;
      out[outPos++] = code;
      old = code;
      continue;
    }

    let current = code;
    let depth = 0;
    if (current === next) {
      stack[depth++] = first[old];
      current = old;
    } else if (current > next) {
      break;
    }
    while (current >= clearCode) {
      if (depth >= stack.length) return out;
      stack[depth++] = suffix[current];
      current = prefix[current];
    }
    const firstByte = current;
    stack[depth++] = firstByte;
    while (depth > 0 && outPos < expectedPixels) out[outPos++] = stack[--depth];

    if (next < 4096) {
      prefix[next] = old;
      suffix[next] = firstByte;
      first[next] = first[old];
      next++;
      if (next === (1 << codeSize) && codeSize < 12) codeSize++;
    }
    old = code;
  }
  return out;
}

class BitWriter {
  constructor() {
    this.bytes = [];
    this.buffer = 0;
    this.count = 0;
  }
  write(code, size) {
    this.buffer |= code << this.count;
    this.count += size;
    while (this.count >= 8) {
      this.bytes.push(this.buffer & 255);
      this.buffer >>>= 8;
      this.count -= 8;
    }
  }
  finish() {
    if (this.count > 0) {
      this.bytes.push(this.buffer & 255);
      this.buffer = 0;
      this.count = 0;
    }
    return this.bytes;
  }
}

function lzwEncode(indices, minCodeSize = 8) {
  const clearCode = 1 << minCodeSize;
  const endCode = clearCode + 1;
  let codeSize = minCodeSize + 1;
  let next = clearCode + 2;
  const dictionary = new Map();
  const writer = new BitWriter();

  writer.write(clearCode, codeSize);
  let prefix = indices[0];
  for (let i = 1; i < indices.length; i++) {
    const suffix = indices[i];
    const key = (prefix << 8) | suffix;
    const found = dictionary.get(key);
    if (found !== undefined) {
      prefix = found;
      continue;
    }
    writer.write(prefix, codeSize);
    if (next < 4096) {
      dictionary.set(key, next++);
      // The decoder builds its dictionary one code behind the encoder, so the
      // encoder must widen one entry later than a naive equality check.
      if (next > (1 << codeSize) && codeSize < 12) codeSize++;
    } else {
      writer.write(clearCode, codeSize);
      dictionary.clear();
      codeSize = minCodeSize + 1;
      next = clearCode + 2;
    }
    prefix = suffix;
  }
  writer.write(prefix, codeSize);
  writer.write(endCode, codeSize);
  return writer.finish();
}

// ---------------------------------------------------------------------------
// Decoding

/**
 * Decode a GIF and call `onFrame(canvas, width, height, delayMs)` for every
 * composited frame. The canvas is reused, so callers that keep pixels must
 * copy them.
 */
export function decodeGif(bytes, onFrame, options = {}) {
  const limit = options.limit ?? bytes.length;
  const maxFrames = options.maxFrames ?? MAX_SOURCE_FRAMES;
  if (!(bytes instanceof Uint8Array) || bytes.length < 13) throw Error('GIF 文件不完整');
  const signature = String.fromCharCode(...bytes.subarray(0, 6));
  if (signature !== 'GIF87a' && signature !== 'GIF89a') throw Error('不是有效的 GIF 文件');
  const state = { pos: 6 };
  const width = readU16(bytes, 6);
  const height = readU16(bytes, 8);
  const packed = bytes[10];
  const backgroundIndex = bytes[11];
  state.pos = 13;
  if (!width || !height || width > MAX_SOURCE_DIMENSION || height > MAX_SOURCE_DIMENSION ||
      width * height > MAX_SOURCE_PIXELS) {
    throw Error(`GIF 尺寸过大：单边最多 ${MAX_SOURCE_DIMENSION} 像素`);
  }
  const globalPalette = packed & 0x80 ? readPalette(bytes, state, 2 << (packed & 7)) : null;
  const canvas = new Uint8ClampedArray(width * height * 4);
  let loop = 1;
  let pendingDelay = 0;
  let pendingDisposal = 0;
  let pendingTransparent = -1;
  let frames = 0;
  let truncated = false;

  const restoreRect = (rect, saved) => {
    for (let y = 0; y < rect.height; y++) {
      const source = y * rect.width * 4;
      const target = ((rect.top + y) * width + rect.left) * 4;
      canvas.set(saved.subarray(source, source + rect.width * 4), target);
    }
  };

  while (state.pos < limit) {
    if (frames >= maxFrames) {
      truncated = true;
      break;
    }
    const block = bytes[state.pos++];
    if (block === 0x3b) break;
    if (block === 0x21) {
      if (state.pos >= bytes.length) break;
      const label = bytes[state.pos++];
      if (label === 0xf9) {
        const size = bytes[state.pos++];
        if (size !== 4) {
          state.pos += size;
          skipSubBlocks(bytes, state, limit);
          continue;
        }
        const packedGce = bytes[state.pos++];
        pendingDelay = readU16(bytes, state.pos);
        state.pos += 2;
        const transparent = bytes[state.pos++];
        pendingDisposal = (packedGce >> 2) & 7;
        pendingTransparent = packedGce & 1 ? transparent : -1;
        state.pos++; // terminator
      } else if (label === 0xff) {
        const size = bytes[state.pos++];
        const app = String.fromCharCode(...bytes.subarray(state.pos, state.pos + Math.min(size, 11)));
        state.pos += size;
        const data = readSubBlocks(bytes, state, limit);
        if ((app.startsWith('NETSCAPE') || app.startsWith('ANIMEXTS')) && data.length >= 3 && data[0] === 1) {
          loop = data[1] | (data[2] << 8);
        }
      } else {
        const size = bytes[state.pos++];
        state.pos += size;
        skipSubBlocks(bytes, state, limit);
      }
      continue;
    }
    if (block === 0x2c) {
      if (state.pos + 9 > bytes.length) break;
      const left = readU16(bytes, state.pos);
      const top = readU16(bytes, state.pos + 2);
      const fw = readU16(bytes, state.pos + 4);
      const fh = readU16(bytes, state.pos + 6);
      const flags = bytes[state.pos + 8];
      state.pos += 9;
      if (!fw || !fh || left + fw > width || top + fh > height) throw Error('GIF 帧区域超出画布');
      const localPalette = flags & 0x80 ? readPalette(bytes, state, 2 << (flags & 7)) : null;
      const interlace = !!(flags & 0x40);
      if (state.pos >= bytes.length) break;
      const minCodeSize = bytes[state.pos++];
      const compressed = readSubBlocks(bytes, state, limit);
      const palette = localPalette || globalPalette;
      if (!palette) throw Error('GIF 缺少调色板');
      const indices = lzwDecode(compressed, minCodeSize, fw * fh);
      let saved = null;
      if (pendingDisposal === 3) {
        saved = new Uint8ClampedArray(fw * fh * 4);
        for (let y = 0; y < fh; y++) {
          const from = ((top + y) * width + left) * 4;
          saved.set(canvas.subarray(from, from + fw * 4), y * fw * 4);
        }
      }
      const rows = [];
      if (interlace) {
        for (const [start, step] of [[0, 8], [4, 8], [2, 4], [1, 2]]) {
          for (let y = start; y < fh; y += step) rows.push(y);
        }
      } else {
        for (let y = 0; y < fh; y++) rows.push(y);
      }
      let source = 0;
      for (const row of rows) {
        let target = ((top + row) * width + left) * 4;
        for (let x = 0; x < fw; x++) {
          const index = indices[source++];
          if (index !== pendingTransparent) {
            const p = index * 3;
            canvas[target] = palette[p];
            canvas[target + 1] = palette[p + 1];
            canvas[target + 2] = palette[p + 2];
            canvas[target + 3] = 255;
          }
          target += 4;
        }
      }
      const delayMs = pendingDelay === 0 ? 100 : pendingDelay * 10;
      onFrame(canvas, width, height, delayMs);
      frames++;
      if (pendingDisposal === 2) {
        for (let y = 0; y < fh; y++) {
          const from = ((top + y) * width + left) * 4;
          canvas.fill(0, from, from + fw * 4);
        }
      } else if (pendingDisposal === 3 && saved) {
        restoreRect({ left, top, width: fw, height: fh }, saved);
      }
      pendingDelay = 0;
      pendingDisposal = 0;
      pendingTransparent = -1;
      continue;
    }
    // Unknown block: stop rather than loop forever.
    break;
  }
  if (!frames) throw Error('GIF 没有有效画面');
  return { width, height, loop, frames, truncated, backgroundIndex };
}

// ---------------------------------------------------------------------------
// Scaling and colour handling

function clamp255(value) {
  return value < 0 ? 0 : value > 255 ? 255 : value;
}

/**
 * Render a source RGBA canvas into the screen canvas.
 * `fit` is one of contain, cover or stretch. Transparent source pixels show
 * the supplied background colour.
 */
export function scaleRgba(source, sourceWidth, sourceHeight, width, height, fit = 'contain', background = [0, 0, 0]) {
  const out = new Uint8ClampedArray(width * height * 4);
  const bgR = background[0] | 0;
  const bgG = background[1] | 0;
  const bgB = background[2] | 0;
  let scale = 1;
  let offsetX = 0;
  let offsetY = 0;
  let drawWidth = width;
  let drawHeight = height;
  if (fit === 'contain') {
    scale = Math.min(width / sourceWidth, height / sourceHeight);
    drawWidth = Math.max(1, Math.round(sourceWidth * scale));
    drawHeight = Math.max(1, Math.round(sourceHeight * scale));
    offsetX = Math.floor((width - drawWidth) / 2);
    offsetY = Math.floor((height - drawHeight) / 2);
  } else if (fit === 'cover') {
    scale = Math.max(width / sourceWidth, height / sourceHeight);
    drawWidth = Math.max(1, Math.round(sourceWidth * scale));
    drawHeight = Math.max(1, Math.round(sourceHeight * scale));
    offsetX = Math.floor((width - drawWidth) / 2);
    offsetY = Math.floor((height - drawHeight) / 2);
  }

  const x0 = new Int32Array(width);
  const x1 = new Int32Array(width);
  const fx = new Float32Array(width);
  const insideX = new Uint8Array(width);
  const ratioX = sourceWidth / drawWidth;
  for (let x = 0; x < width; x++) {
    const sx = (x - offsetX + 0.5) * ratioX - 0.5;
    if (sx < -0.5 || sx > sourceWidth - 0.5 || x < offsetX || x >= offsetX + drawWidth) {
      insideX[x] = 0;
      continue;
    }
    insideX[x] = 1;
    const base = Math.floor(sx);
    const frac = sx - base;
    const a = Math.max(0, Math.min(sourceWidth - 1, base));
    const b = Math.max(0, Math.min(sourceWidth - 1, base + 1));
    x0[x] = a;
    x1[x] = b;
    fx[x] = frac;
  }
  const ratioY = sourceHeight / drawHeight;
  for (let y = 0; y < height; y++) {
    const sy = (y - offsetY + 0.5) * ratioY - 0.5;
    const rowInside = sy >= -0.5 && sy <= sourceHeight - 0.5 && y >= offsetY && y < offsetY + drawHeight;
    const baseY = Math.floor(sy);
    const fy = rowInside ? sy - baseY : 0;
    const ya = Math.max(0, Math.min(sourceHeight - 1, baseY));
    const yb = Math.max(0, Math.min(sourceHeight - 1, baseY + 1));
    const rowA = ya * sourceWidth * 4;
    const rowB = yb * sourceWidth * 4;
    let target = y * width * 4;
    if (!rowInside) {
      for (let x = 0; x < width; x++) {
        out[target] = bgR;
        out[target + 1] = bgG;
        out[target + 2] = bgB;
        out[target + 3] = 255;
        target += 4;
      }
      continue;
    }
    for (let x = 0; x < width; x++) {
      if (!insideX[x]) {
        out[target] = bgR;
        out[target + 1] = bgG;
        out[target + 2] = bgB;
        out[target + 3] = 255;
        target += 4;
        continue;
      }
      const ax = x0[x];
      const bx = x1[x];
      const tx = fx[x];
      const ax4 = ax * 4;
      const bx4 = bx * 4;
      const w00 = (1 - tx) * (1 - fy);
      const w10 = tx * (1 - fy);
      const w01 = (1 - tx) * fy;
      const w11 = tx * fy;
      const a00 = source[rowA + ax4 + 3] / 255;
      const a10 = source[rowA + bx4 + 3] / 255;
      const a01 = source[rowB + ax4 + 3] / 255;
      const a11 = source[rowB + bx4 + 3] / 255;
      const alpha = w00 * a00 + w10 * a10 + w01 * a01 + w11 * a11;
      const r = w00 * source[rowA + ax4] * a00 + w10 * source[rowA + bx4] * a10 +
                w01 * source[rowB + ax4] * a01 + w11 * source[rowB + bx4] * a11;
      const g = w00 * source[rowA + ax4 + 1] * a00 + w10 * source[rowA + bx4 + 1] * a10 +
                w01 * source[rowB + ax4 + 1] * a01 + w11 * source[rowB + bx4 + 1] * a11;
      const b = w00 * source[rowA + ax4 + 2] * a00 + w10 * source[rowA + bx4 + 2] * a10 +
                w01 * source[rowB + ax4 + 2] * a01 + w11 * source[rowB + bx4 + 2] * a11;
      out[target] = clamp255(Math.round(r + bgR * (1 - alpha)));
      out[target + 1] = clamp255(Math.round(g + bgG * (1 - alpha)));
      out[target + 2] = clamp255(Math.round(b + bgB * (1 - alpha)));
      out[target + 3] = 255;
      target += 4;
    }
  }
  return out;
}

export function decodeGifToFrames(bytes, options = {}) {
  const width = options.width ?? SCREEN_WIDTH;
  const height = options.height ?? SCREEN_HEIGHT;
  const fit = options.fit ?? 'contain';
  const background = options.background ?? [0, 0, 0];
  const maxFrames = options.maxFrames ?? MAX_SOURCE_FRAMES;
  const frames = [];
  let truncated = false;
  let meta = null;
  meta = decodeGif(bytes, (canvas, sw, sh, delayMs) => {
    if (frames.length >= maxFrames) {
      truncated = true;
      return;
    }
    const rgba = scaleRgba(canvas, sw, sh, width, height, fit, background);
    frames.push({ rgba, delayMs: Math.max(MIN_FRAME_DELAY_MS, delayMs) });
  }, { maxFrames: maxFrames + 1 });
  const durationMs = frames.reduce((total, frame) => total + frame.delayMs, 0);
  return {
    width,
    height,
    sourceWidth: meta.width,
    sourceHeight: meta.height,
    sourceFrames: meta.frames,
    loop: meta.loop,
    truncated: truncated || meta.truncated || frames.length < meta.frames,
    frames,
    durationMs,
    background,
    fit,
  };
}

// ---------------------------------------------------------------------------
// Timing

export function resampleFrames(frames, fps, options = {}) {
  if (!frames.length) throw Error('没有可用的画面');
  const maxFrames = options.maxFrames ?? 500;
  const step = 1000 / Math.max(1, Math.min(50, fps));
  const starts = [];
  let total = 0;
  for (const frame of frames) {
    starts.push(total);
    total += Math.max(MIN_FRAME_DELAY_MS, frame.delayMs);
  }
  const out = [];
  let index = 0;
  let truncated = false;
  for (let time = 0; time < total - 0.001; time += step) {
    while (index + 1 < frames.length && starts[index + 1] <= time + 0.001) index++;
    const delay = Math.min(step, total - time);
    const previous = out[out.length - 1];
    if (previous && previous.source === index) {
      previous.delayMs += delay;
    } else {
      if (out.length >= maxFrames) {
        truncated = true;
        break;
      }
      out.push({ rgba: frames[index].rgba, source: index, delayMs: delay });
    }
  }
  if (!out.length) out.push({ rgba: frames[0].rgba, source: 0, delayMs: Math.min(1000, total) });
  return {
    frames: out,
    durationMs: out.reduce((sum, frame) => sum + frame.delayMs, 0),
    truncated,
    fps,
  };
}

export function decimateFrames(frames, keep) {
  if (keep >= frames.length) return frames.slice();
  if (keep <= 1) {
    return [{ ...frames[0], delayMs: frames.reduce((sum, frame) => sum + frame.delayMs, 0) }];
  }
  const out = [];
  for (let i = 0; i < keep; i++) {
    const from = Math.floor(i * frames.length / keep);
    const to = Math.max(from + 1, Math.floor((i + 1) * frames.length / keep));
    let delay = 0;
    for (let j = from; j < to; j++) delay += frames[j].delayMs;
    out.push({ ...frames[from], delayMs: delay });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Quantization

function medianCut(colors, maxColors) {
  if (!colors.length) return [[0, 0, 0]];
  const boxOf = (list) => {
    let rMin = 255, rMax = 0, gMin = 255, gMax = 0, bMin = 255, bMax = 0, count = 0;
    for (const color of list) {
      rMin = Math.min(rMin, color.r); rMax = Math.max(rMax, color.r);
      gMin = Math.min(gMin, color.g); gMax = Math.max(gMax, color.g);
      bMin = Math.min(bMin, color.b); bMax = Math.max(bMax, color.b);
      count += color.count;
    }
    return { list, rMin, rMax, gMin, gMax, bMin, bMax, count };
  };
  let boxes = [boxOf(colors)];
  const target = Math.max(1, Math.min(maxColors, colors.length));
  while (boxes.length < target) {
    let bestIndex = -1;
    let bestScore = -1;
    for (let i = 0; i < boxes.length; i++) {
      const box = boxes[i];
      if (box.list.length < 2) continue;
      const score = (box.rMax - box.rMin) + (box.gMax - box.gMin) + (box.bMax - box.bMin);
      const weighted = score * Math.log2(box.count + 2);
      if (weighted > bestScore) {
        bestScore = weighted;
        bestIndex = i;
      }
    }
    if (bestIndex < 0) break;
    const box = boxes[bestIndex];
    const ranges = [box.rMax - box.rMin, box.gMax - box.gMin, box.bMax - box.bMin];
    const channel = ranges[0] >= ranges[1] && ranges[0] >= ranges[2] ? 'r' : ranges[1] >= ranges[2] ? 'g' : 'b';
    const sorted = box.list.slice().sort((a, b) => a[channel] - b[channel]);
    let half = box.count / 2;
    let split = 1;
    let accumulated = 0;
    for (let i = 0; i < sorted.length - 1; i++) {
      accumulated += sorted[i].count;
      split = i + 1;
      if (accumulated >= half) break;
    }
    split = Math.max(1, Math.min(sorted.length - 1, split));
    boxes.splice(bestIndex, 1, boxOf(sorted.slice(0, split)), boxOf(sorted.slice(split)));
  }
  return boxes.map((box) => {
    let r = 0, g = 0, b = 0, count = 0;
    for (const color of box.list) {
      r += color.r * color.count;
      g += color.g * color.count;
      b += color.b * color.count;
      count += color.count;
    }
    return count ? [Math.round(r / count), Math.round(g / count), Math.round(b / count)] : [0, 0, 0];
  });
}

function buildPalette(frames, maxColors) {
  const sumsR = new Float64Array(32768);
  const sumsG = new Float64Array(32768);
  const sumsB = new Float64Array(32768);
  const counts = new Uint32Array(32768);
  let totalPixels = 0;
  for (const frame of frames) totalPixels += frame.rgba.length / 4;
  const step = Math.max(1, Math.floor(totalPixels / 240000));
  for (const frame of frames) {
    const data = frame.rgba;
    for (let pixel = 0; pixel < data.length; pixel += 4 * step) {
      const r = data[pixel];
      const g = data[pixel + 1];
      const b = data[pixel + 2];
      const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
      sumsR[key] += r;
      sumsG[key] += g;
      sumsB[key] += b;
      counts[key]++;
    }
  }
  const colors = [];
  for (let i = 0; i < 32768; i++) {
    const count = counts[i];
    if (!count) continue;
    colors.push({
      r: Math.round(sumsR[i] / count),
      g: Math.round(sumsG[i] / count),
      b: Math.round(sumsB[i] / count),
      count,
    });
  }
  if (!colors.length) colors.push({ r: 0, g: 0, b: 0, count: 1 });
  return medianCut(colors, maxColors);
}

export function markerSafePalette(palette) {
  const padded = new Uint8Array(768);
  for (let i = 0; i < Math.min(256, palette.length); i++) {
    padded[i * 3] = palette[i][0];
    padded[i * 3 + 1] = palette[i][1];
    padded[i * 3 + 2] = palette[i][2];
  }
  if (palette.length >= 254) {
    let match = true;
    for (let i = 0; i < 12; i++) {
      if (padded[250 * 3 + i] !== CAT_MARKERS[i]) {
        match = false;
        break;
      }
    }
    if (match) {
      // Keep the Rainy75 V2 typing-cat firmware from claiming this GIF.
      for (let i = 0; i < 3; i++) {
        const tmp = padded[i];
        padded[i] = padded[250 * 3 + i];
        padded[250 * 3 + i] = tmp;
      }
      const swap = palette[0];
      palette[0] = palette[250];
      palette[250] = swap;
    }
  }
  return padded;
}

function buildLookup(palette) {
  const lookup = new Uint8Array(32768);
  const r = new Int32Array(palette.length);
  const g = new Int32Array(palette.length);
  const b = new Int32Array(palette.length);
  for (let i = 0; i < palette.length; i++) {
    r[i] = palette[i][0];
    g[i] = palette[i][1];
    b[i] = palette[i][2];
  }
  for (let key = 0; key < 32768; key++) {
    const cr = ((key >> 10) & 31) * 8 + 4;
    const cg = ((key >> 5) & 31) * 8 + 4;
    const cb = (key & 31) * 8 + 4;
    let best = 0;
    let bestDistance = Infinity;
    for (let i = 0; i < palette.length; i++) {
      const dr = cr - r[i];
      const dg = cg - g[i];
      const db = cb - b[i];
      const distance = dr * dr * 2 + dg * dg * 4 + db * db * 3;
      if (distance < bestDistance) {
        bestDistance = distance;
        best = i;
      }
    }
    lookup[key] = best;
  }
  return lookup;
}

function mapFrame(rgba, lookup, palette, dither) {
  const width = SCREEN_WIDTH;
  const height = SCREEN_HEIGHT;
  const out = new Uint8Array(width * height);
  if (!dither) {
    for (let pixel = 0, at = 0; pixel < out.length; pixel++, at += 4) {
      out[pixel] = lookup[((rgba[at] >> 3) << 10) | ((rgba[at + 1] >> 3) << 5) | (rgba[at + 2] >> 3)];
    }
    return out;
  }
  const current = new Float32Array((width + 2) * 3);
  const next = new Float32Array((width + 2) * 3);
  for (let y = 0; y < height; y++) {
    next.fill(0);
    for (let x = 0; x < width; x++) {
      const offset = (x + 1) * 3;
      const at = (y * width + x) * 4;
      const r = clamp255(Math.round(rgba[at] + current[offset]));
      const g = clamp255(Math.round(rgba[at + 1] + current[offset + 1]));
      const b = clamp255(Math.round(rgba[at + 2] + current[offset + 2]));
      const index = lookup[((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3)];
      out[y * width + x] = index;
      const pr = palette[index][0];
      const pg = palette[index][1];
      const pb = palette[index][2];
      const er = r - pr;
      const eg = g - pg;
      const eb = b - pb;
      current[offset + 3] += er * 7 / 16;
      current[offset + 4] += eg * 7 / 16;
      current[offset + 5] += eb * 7 / 16;
      next[offset - 3] += er * 3 / 16;
      next[offset - 2] += eg * 3 / 16;
      next[offset - 1] += eb * 3 / 16;
      next[offset] += er * 5 / 16;
      next[offset + 1] += eg * 5 / 16;
      next[offset + 2] += eb * 5 / 16;
      next[offset + 3] += er * 1 / 16;
      next[offset + 4] += eg * 1 / 16;
      next[offset + 5] += eb * 1 / 16;
    }
    current.set(next);
  }
  return out;
}

export function quantizeFrames(frames, maxColors = MAX_COLORS, dither = false) {
  const palette = buildPalette(frames, maxColors);
  const safe = markerSafePalette(palette);
  const lookup = buildLookup(palette);
  const mapped = frames.map((frame) => mapFrame(frame.rgba, lookup, palette, dither));
  return { palette: safe, colors: palette, frames: mapped, colorCount: palette.length };
}

// ---------------------------------------------------------------------------
// Encoding

const INTERLACE_ROWS = (() => {
  const rows = [];
  for (const [start, step] of [[0, 8], [4, 8], [2, 4], [1, 2]]) {
    for (let y = start; y < SCREEN_HEIGHT; y += step) rows.push(y);
  }
  return Uint16Array.from(rows);
})();

function interlace(indices) {
  const out = new Uint8Array(indices.length);
  let at = 0;
  for (const row of INTERLACE_ROWS) {
    out.set(indices.subarray(row * SCREEN_WIDTH, (row + 1) * SCREEN_WIDTH), at);
    at += SCREEN_WIDTH;
  }
  return out;
}

function writeBlocks(output, data) {
  for (let at = 0; at < data.length; at += 255) {
    const size = Math.min(255, data.length - at);
    output.push(size);
    for (let i = 0; i < size; i++) output.push(data[at + i]);
  }
  output.push(0);
}

export function encodeGif(indicesFrames, palette, delaysMs, options = {}) {
  if (!indicesFrames.length) throw Error('没有可编码的帧');
  const loop = options.loop ?? 0;
  const output = [];
  const push = (...values) => {
    for (const value of values) output.push(value & 255);
  };
  push(0x47, 0x49, 0x46, 0x38, 0x39, 0x61);
  push(SCREEN_WIDTH & 255, SCREEN_WIDTH >>> 8, SCREEN_HEIGHT & 255, SCREEN_HEIGHT >>> 8);
  push(0x87, 0, 0);
  for (let i = 0; i < 768; i++) output.push(palette[i]);
  push(0x21, 0xff, 0x0b);
  push(...new TextEncoder().encode('NETSCAPE2.0'));
  push(0x03, 0x01, loop & 255, (loop >>> 8) & 255, 0);
  const delays = gifDelays(indicesFrames, delaysMs);
  for (let frame = 0; frame < indicesFrames.length; frame++) {
    const delay = delays[frame] / 10;
    push(0x21, 0xf9, 0x04, 0x04, delay & 255, (delay >>> 8) & 255, 0, 0);
    push(0x2c, 0, 0, 0, 0, SCREEN_WIDTH & 255, SCREEN_WIDTH >>> 8, SCREEN_HEIGHT & 255, SCREEN_HEIGHT >>> 8, 0x40);
    push(0x08);
    writeBlocks(output, lzwEncode(interlace(indicesFrames[frame]), 8));
  }
  push(0x3b);
  return Uint8Array.from(output);
}

// ---------------------------------------------------------------------------
// Whole pipeline

function gifDelays(frames, delaysMs) {
  let requested = 0;
  let written = 0;
  return frames.map((_, index) => {
    requested += delaysMs[index] ?? 100;
    const delay = Math.max(MIN_FRAME_DELAY_MS,
      Math.min(MAX_GIF_DELAY_MS, Math.round(requested / 10) * 10 - written));
    written += delay;
    return delay;
  });
}

function samePixels(first, second) {
  if (!first) return false;
  for (let at = 0; at < second.length; at++) {
    if (first[at] !== second[at]) return false;
  }
  return true;
}

function mergeIdenticalFrames(indices, frames) {
  const images = [];
  const holds = [];
  for (let index = 0; index < indices.length; index++) {
    const pixels = indices[index];
    let remaining = frames[index].delayMs;
    if (samePixels(images.at(-1), pixels)) {
      const last = holds.at(-1);
      const extra = Math.min(remaining, MAX_GIF_DELAY_MS - last.delayMs);
      last.delayMs += extra;
      remaining -= extra;
    }
    while (remaining > 0) {
      const delayMs = Math.min(MAX_GIF_DELAY_MS, remaining);
      images.push(pixels);
      holds.push({ ...frames[index], delayMs });
      remaining -= delayMs;
    }
  }
  return { images, holds };
}

function encodeAnimation(frames, quantized) {
  const merged = mergeIdenticalFrames(quantized.frames, frames);
  const delays = gifDelays(merged.images, merged.holds.map(frame => frame.delayMs));
  return {
    gif: encodeGif(merged.images, quantized.palette, delays),
    indices: merged.images,
    frames: merged.holds.map((frame, index) => ({...frame, delayMs: delays[index]})),
    durationMs: delays.reduce((sum, delay) => sum + delay, 0),
  };
}

export function buildAnimation(sourceFrames, options = {}) {
  const fps = options.fps ?? DEFAULT_FPS;
  const colors = options.colors ?? MAX_COLORS;
  const dither = options.dither ?? false;
  const budgetBytes = options.budgetBytes ?? Infinity;
  if (!sourceFrames.length) throw Error('没有可用的画面');
  const maxFrames = options.maxFrames ?? 500;
  const sampled = fps === 0
    ? {
        frames: sourceFrames.slice(0, maxFrames).map(frame => ({
          ...frame, delayMs: Math.max(MIN_FRAME_DELAY_MS, frame.delayMs),
        })),
        truncated: sourceFrames.length > maxFrames,
      }
    : resampleFrames(sourceFrames, fps, { maxFrames });
  const colorSteps = [colors, 128, 64, 32, 16].filter((value, index, list) =>
    value <= colors && list.indexOf(value) === index);
  let smallest = null;
  let best = null;

  // Keep the animation's original motion while trying smaller palettes.
  // Once necessary, choose the palette that actually used the least space.
  for (const count of colorSteps) {
    for (const useDither of (count === colors && dither ? [true, false] : [false])) {
      const quantized = quantizeFrames(sampled.frames, count, useDither);
      const encoded = encodeAnimation(sampled.frames, quantized);
      best = { ...encoded, quantized, dither: useDither };
      if (!smallest || best.gif.length < smallest.gif.length) smallest = best;
      if (best.gif.length <= budgetBytes) break;
    }
    if (best.gif.length <= budgetBytes) break;
  }

  let decimated = false;
  if (best.gif.length > budgetBytes) {
    best = smallest;
    const originals = sampled.frames.map((frame, position) => ({ ...frame, position }));
    let count = originals.length;
    while (best.gif.length > budgetBytes && count > 1) {
      const ratio = budgetBytes / best.gif.length;
      count = Math.max(1, Math.min(count - 1, Math.floor(count * ratio)));
      const frames = decimateFrames(originals, count);
      const indices = frames.map(frame => best.quantized.frames[frame.position]);
      best = { ...best, ...encodeAnimation(frames, { ...best.quantized, frames: indices }) };
      decimated = true;
    }
  }

  const { quantized, ...result } = best;
  return {
    ...result,
    palette: quantized.palette,
    colorCount: quantized.colorCount,
    fps,
    encodedFps: result.frames.length * 1000 / result.durationMs,
    budgetBytes,
    fits: result.gif.length <= budgetBytes,
    sourceTruncated: sampled.truncated,
    decimated,
  };
}

export function gifSummary(bytes) {
  const frames = [];
  let meta = null;
  try {
    meta = decodeGif(bytes, (canvas, width, height, delayMs) => {
      frames.push(delayMs);
    }, { maxFrames: 1000 });
  } catch (error) {
    return { valid: false, error: error.message };
  }
  return {
    valid: true,
    width: meta.width,
    height: meta.height,
    loop: meta.loop,
    frames: frames.length,
    durationMs: frames.reduce((sum, delay) => sum + delay, 0),
  };
}
