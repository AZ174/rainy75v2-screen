// SPDX-License-Identifier: MIT
// Offline tests for the screen asset uploader. No device access.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {crc16} from '../web/protocol.mjs';
import {AppClient} from '../web/hid.mjs';
import {
  assetName,
  slotFileName,
  encodeScreenImage,
  uploadScreenFile,
  readScreenFreeBytes,
  screenGifBudget,
  MAX_SCREEN_FILE,
  summarizeFiles,
  statusText,
  formatBytes,
} from '../web/gif-upload.mjs';

class FakeApp {
  constructor() {
    this.calls = [];
    this.failAt = null;
  }
  async control(op) {
    this.calls.push({kind: 'control', op});
  }
  async stock(sub, a, b, c, payload = [], options = {}) {
    this.calls.push({kind: 'stock', sub, a, b, c, payload: Uint8Array.from(payload), options});
    if (this.failAt && this.failAt(sub, a)) {
      throw Object.assign(Error('simulated failure'), {status: 4, assetCommand: sub});
    }
  }
}

test('8.3 asset names match the stock protocol', () => {
  assert.equal(assetName('S1.GIF'), 'S1      GIF');
  assert.equal(assetName('S2.GIF'), 'S2      GIF');
  assert.equal(assetName('S4.GIF'), 'S4      GIF');
  assert.equal(assetName('S1.GIF').length, 11);
  assert.equal(slotFileName('S3'), 'S3.GIF');
  assert.throws(() => slotFileName('S9'), /未知槽位/);
});

test('static PNG or JPEG pixels go to a native little-endian RGB565 slot', async () => {
  const rgba = new Uint8Array(320 * 172 * 4);
  rgba.set([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255]);
  const bytes = encodeScreenImage(rgba);
  assert.equal(bytes.length, 110080);
  assert.deepEqual([...bytes.subarray(0, 6)], [0, 248, 224, 7, 31, 0]);
  assert.deepEqual([...bytes.subarray(-2)], [0, 0]);
  assert.throws(() => encodeScreenImage(new Uint8Array(3)), /320×172/);
  const name = slotFileName('S2', 'image');
  assert.equal(name, 'S2.BIN');
  const app = new FakeApp();
  await uploadScreenFile(app, {name, bytes});
  const begin = app.calls.find(call => call.sub===1);
  assert.equal(new TextDecoder().decode(begin.payload.subarray(0,11)), 'S2      BIN');
  assert.equal(new DataView(begin.payload.buffer).getUint32(11,true), 110080);
});

test('uploadScreenFile writes begin, 232-byte data chunks, finish and resume', async () => {
  const app = new FakeApp();
  const bytes = new Uint8Array(300);
  for (let i = 0; i < bytes.length; i++) bytes[i] = i & 255;
  const progress = [];
  await uploadScreenFile(app, {
    name: 'S1.GIF',
    bytes,
    pollMs: 8,
    progress: (ratio, sent, total) => progress.push([ratio, sent, total]),
  });
  const calls = app.calls;
  assert.deepEqual(calls.map((call) => call.kind === 'control' ? `control:${call.op}` : `stock:${call.sub}`), [
    'control:2',
    'stock:1',
    'stock:2',
    'stock:2',
    'stock:3',
    'control:5',
  ]);
  const begin = calls[1];
  assert.equal(begin.payload.length, 17);
  assert.equal(new TextDecoder().decode(begin.payload.subarray(0, 11)), 'S1      GIF');
  assert.equal(new DataView(begin.payload.buffer).getUint32(11, true), bytes.length);
  assert.equal(new DataView(begin.payload.buffer).getUint16(15, true), crc16(bytes));
  const chunks = calls.filter((call) => call.sub === 2).map((call) => call.payload);
  assert.equal(chunks[0].length, 232);
  assert.equal(chunks[1].length, 68);
  assert.deepEqual(Buffer.concat(chunks), Buffer.from(bytes));
  assert.equal(calls[2].a, 0);
  assert.equal(calls[3].a, 1);
  assert.equal(calls[4].payload[0], crc16(bytes) & 255);
  assert.equal(calls[4].payload[1], (crc16(bytes) >>> 8) & 255);
  assert.deepEqual(progress.at(-1), [1, 300, 300]);
});

test('uploadScreenFile aborts and resumes when the data phase fails', async () => {
  const app = new FakeApp();
  app.failAt = (sub, a) => sub === 2 && a === 1;
  const bytes = new Uint8Array(300);
  await assert.rejects(uploadScreenFile(app, {name: 'S2.GIF', bytes}), (error) => {
    assert.equal(error.status, 4);
    assert.equal(error.code, 'IPS_SPACE');
    return true;
  });
  const subs = app.calls.filter((call) => call.kind === 'stock').map((call) => call.sub);
  assert.ok(subs.includes(4), 'abort must be sent');
  assert.ok(!subs.includes(3), 'finish must not be sent');
  assert.equal(app.calls.at(-1).kind, 'control');
  assert.equal(app.calls.at(-1).op, 5);
});

test('summarizeFiles finds slots and CAT.BIN', () => {
  const summary = summarizeFiles([
    {name: 'S1.GIF', bytes: 12164},
    {name: 'S3.BIN', bytes: 5000},
    {name: 'CAT.BIN', bytes: 611200},
  ]);
  assert.equal(summary.total, 628364);
  assert.equal(summary.hasCat, true);
  assert.equal(summary.slots.S1.bytes, 12164);
  assert.equal(summary.slots.S3.bytes, 5000);
  assert.equal(summary.slots.S2, undefined);
  assert.equal(formatBytes(611200), '596.9 KiB');
  assert.match(statusText(4), /空间不足/);
  assert.match(statusText(99), /99/);
});

test('stock upload rejection exposes the firmware space reading for legacy screens', async () => {
  const app = new AppClient({});
  app.sendAwait = async (_, accept) => accept({sub: 1, status: 4, value: 2600});
  await assert.rejects(app.stock(1), error =>
    error.status === 4 && error.freeBytes === 2600 * 1024);
});

test('automatic GIF budget uses reported FAT space and distinguishes a full volume', async () => {
  const calls = [];
  const app = {queryIps: async id => { calls.push(id); return 2870; }};
  assert.equal(await readScreenFreeBytes(app, 0x4361), null);
  assert.deepEqual(calls, []);
  const available = await readScreenFreeBytes(app, 0x4362);
  assert.deepEqual(calls, [31]);
  assert.equal(available, 2870 * 4096);
  assert.equal(screenGifBudget(available, 0), available);
  assert.equal(screenGifBudget(available, 2048), 2 * 1024 * 1024);
  assert.equal(screenGifBudget(0, 2048), 0);
  assert.equal(screenGifBudget(null, 0), MAX_SCREEN_FILE);
  assert.equal(screenGifBudget(0xfffe * 4096, 0), MAX_SCREEN_FILE);
  assert.equal(await readScreenFreeBytes({queryIps: async () => 0}, 0x4362), 0);
  assert.equal(await readScreenFreeBytes({queryIps: async () => 0xffff}, 0x4362), null);
});

test('gif.html contains every element used by gif-app.mjs', async () => {
  const html = await readFile(new URL('../web/gif.html', import.meta.url), 'utf8');
  const app = await readFile(new URL('../web/gif-app.mjs', import.meta.url), 'utf8');
  const ids = new Set([...app.matchAll(/\$\('([^']+)'\)/g)].map((match) => match[1]));
  assert.ok(ids.size > 20);
  for (const id of ids) assert.ok(html.includes(`id="${id}"`), `gif.html is missing id ${id}`);
});
