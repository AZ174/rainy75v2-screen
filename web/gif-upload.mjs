// SPDX-License-Identifier: MIT
// Screen-side asset transfer for the Rainy75 V2 IPS display.
//
// The display app exposes the stock 8.3 asset protocol (sub-commands 1..4)
// through the keyboard's WebHID interface. The typing-cat workflow uses it to
// write S1.GIF and CAT.BIN; this module generalises the same transport to any
// slot file so the GIF lab can write S1.GIF ... S4.GIF.
import {crc16} from './protocol.mjs';
import {SCREEN_WIDTH, SCREEN_HEIGHT} from './gif-codec.mjs';

export const GIF_SLOTS = ['S1', 'S2', 'S3', 'S4'];
export const CHUNK_BYTES = 232;
// Chunks use a zero-based, unsigned 16-bit sequence.
export const MAX_SCREEN_FILE = 0x10000 * CHUNK_BYTES;
export const STORAGE_QUERY_REVISION = 0x4362;
const FAT_SECTOR_BYTES = 4096;

export async function readScreenFreeBytes(app, revision) {
  if (!app || !(revision >= STORAGE_QUERY_REVISION)) return null;
  const sectors = await app.queryIps(31);
  return sectors === 0xffff ? null : sectors * FAT_SECTOR_BYTES;
}

export function screenGifBudget(freeBytes, manualKiB) {
  const manual = Number.isFinite(manualKiB) && manualKiB > 0
    ? Math.floor(manualKiB) * 1024
    : MAX_SCREEN_FILE;
  return Math.min(freeBytes ?? MAX_SCREEN_FILE, manual, MAX_SCREEN_FILE);
}

export const SLOT_DESCRIPTIONS = {
  S1: '打字猫默认槽位。写入自定义图片或 GIF 会替换打字猫画面；CAT.BIN 不会被改动。',
  S2: '第二个 GIF 槽位。在键盘上切到 S2 查看。',
  S3: '第三个 GIF 槽位。在键盘上切到 S3 查看。',
  S4: '第四个 GIF 槽位。在键盘上切到 S4 查看。',
};

const STATUS_TEXT = {
  1: '屏幕无法分配文件句柄',
  2: '文件大小与固件不匹配',
  3: '屏幕没有剩余的素材缓存空间',
  4: '屏幕存储空间不足',
  5: '素材校验未通过',
  6: '读取素材页面失败',
  7: '文件写入范围错误',
  20: '找不到 CAT.BIN',
};

export function statusText(status) {
  return STATUS_TEXT[status] || `屏幕返回状态 ${status}`;
}

/** Format an 8.3 name as the 11-byte padded field used by the asset protocol. */
export function assetName(name) {
  const text = String(name || '').toUpperCase();
  const dot = text.lastIndexOf('.');
  const base = (dot < 0 ? text : text.slice(0, dot)).replace(/[^A-Z0-9_]/g, '').slice(0, 8);
  const extension = (dot < 0 ? '' : text.slice(dot + 1)).replace(/[^A-Z0-9_]/g, '').slice(0, 3);
  if (!base) throw Error('无效的屏幕文件名');
  return base.padEnd(8, ' ') + extension.padEnd(3, ' ');
}

export function slotFileName(slot, kind = 'gif') {
  if (!GIF_SLOTS.includes(slot)) throw Error(`未知槽位 ${slot}`);
  if (kind !== 'gif' && kind !== 'image') throw Error('未知素材格式');
  return `${slot}.${kind === 'image' ? 'BIN' : 'GIF'}`;
}

export function encodeScreenImage(rgba) {
  const pixels = SCREEN_WIDTH * SCREEN_HEIGHT;
  if (rgba.length !== pixels * 4) throw Error('请选择 320×172 的图片画面');
  const bytes = new Uint8Array(pixels * 2);
  const output = new DataView(bytes.buffer);
  for (let i = 0; i < pixels; i++) {
    const p = i * 4;
    const color = (rgba[p] >> 3) << 11 | (rgba[p + 1] >> 2) << 5 | (rgba[p + 2] >> 3);
    output.setUint16(i * 2, color, true);
  }
  return bytes;
}

function abortError() {
  const error = new Error('操作已取消');
  error.name = 'AbortError';
  return error;
}

/**
 * Write one file to the display's FAT partition.
 *
 * @param {object} app AppClient instance (hid.mjs)
 * @param {object} options
 * @param {string} options.name  8.3 file name, for example S1.GIF
 * @param {Uint8Array} options.bytes file contents
 * @param {(ratio:number, sent:number, total:number)=>void} [options.progress]
 * @param {(stage:string)=>void} [options.stage]
 * @param {AbortSignal} [options.signal]
 */
export async function uploadScreenFile(app, {name, bytes, progress = () => {}, stage = () => {}, signal, pollMs = 8} = {}) {
  if (!app || typeof app.stock !== 'function') throw Error('尚未连接屏幕');
  if (!(bytes instanceof Uint8Array)) bytes = new Uint8Array(bytes);
  if (!bytes.length) throw Error('文件内容为空');
  if (bytes.length > MAX_SCREEN_FILE) throw Error(`文件超过素材传输协议的 ${formatBytes(MAX_SCREEN_FILE)} 上限`);
  const padded = assetName(name);
  const crc = crc16(bytes);
  const begin = new Uint8Array(17);
  begin.set(new TextEncoder().encode(padded), 0);
  new DataView(begin.buffer).setUint32(11, bytes.length, true);
  new DataView(begin.buffer).setUint16(15, crc, true);

  let paused = false;
  let complete = false;
  let failure = null;
  try {
    if (signal?.aborted) throw abortError();
    stage('pause');
    await app.control(2);
    paused = true;
    if (signal?.aborted) throw abortError();
    stage('begin');
    await app.stock(1, 0, 0, 0, begin);
    stage('data');
    let sent = 0;
    for (let offset = 0, seq = 0; offset < bytes.length; offset += CHUNK_BYTES, seq++) {
      if (signal?.aborted) throw abortError();
      const chunk = bytes.subarray(offset, Math.min(offset + CHUNK_BYTES, bytes.length));
      await app.stock(2, seq & 255, seq >>> 8, 0, chunk, {pollMs});
      sent += chunk.length;
      progress(Math.min(1, sent / bytes.length), sent, bytes.length);
    }
    stage('verify');
    await app.stock(3, 0, 0, 0, [crc & 255, crc >>> 8]);
    complete = true;
    stage('done');
  } catch (error) {
    failure = error;
    if (error && typeof error === 'object') {
      if (error.status === 4) error.code = 'IPS_SPACE';
      error.assetName = padded;
    }
    throw error;
  } finally {
    if (paused) {
      if (!complete) {
        try {
          await app.stock(4);
        } catch {}
      }
      try {
        await app.control(5);
      } catch (error) {
        if (!failure) failure = error;
      }
    }
  }
}

/** Read the display's FAT directory. */
export async function readScreenFiles(app) {
  if (!app || typeof app.listFiles !== 'function') throw Error('尚未连接屏幕');
  const rows = await app.listFiles();
  return rows.map((row) => ({name: String(row.name).toUpperCase(), bytes: row.bytes}));
}

export function summarizeFiles(rows) {
  const slots = {};
  let total = 0;
  let hasCat = false;
  for (const row of rows || []) {
    total += row.bytes || 0;
    if (row.name === 'CAT.BIN') hasCat = true;
    for (const slot of GIF_SLOTS) {
      if (row.name === `${slot}.GIF` || row.name === `${slot}.BIN`) {
        if (!slots[slot] || row.name.endsWith('.GIF')) slots[slot] = row;
      }
    }
  }
  return {slots, total, hasCat, count: rows?.length || 0};
}

export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(2)} MiB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${bytes} B`;
}

export function formatDuration(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return '—';
  if (ms >= 60000) return `${Math.floor(ms / 60000)}分${Math.round((ms % 60000) / 1000)}秒`;
  return `${(ms / 1000).toFixed(1)} 秒`;
}
