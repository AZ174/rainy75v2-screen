// SPDX-License-Identifier: MIT
// Rainy75 V2 custom GIF uploader: WebHID screen file transfer + browser-side
// GIF conversion. The page is served locally by the local workbench.
import {AppClient} from './hid.mjs';
import {
  decodeGifToFrames,
  scaleRgba,
  buildAnimation,
  SCREEN_WIDTH,
  SCREEN_HEIGHT,
  MAX_INPUT_BYTES,
} from './gif-codec.mjs';
import {
  GIF_SLOTS,
  SLOT_DESCRIPTIONS,
  slotFileName,
  encodeScreenImage,
  uploadScreenFile,
  readScreenFiles,
  readScreenFreeBytes,
  screenGifBudget,
  MAX_SCREEN_FILE,
  summarizeFiles,
  formatBytes,
  formatDuration,
  statusText,
} from './gif-upload.mjs';

const $ = (id) => document.getElementById(id);
const IPS_CAP = 0x5536;
const CAT_PROTOCOL = 0x4341;

let app = null;
let files = [];
let revision = null;
let freeBytes = null;
let summary = {slots: {}, total: 0, hasCat: false, count: 0};
let source = null;
let generated = null;
let busy = false;
let convertTimer = 0;
let rebuildTimer = 0;

const preview = {
  frames: [],
  delays: [],
  palette: null,
  index: 0,
  playing: true,
  last: 0,
  acc: 0,
  raf: 0,
};
const previewBuffer = new Uint8ClampedArray(SCREEN_WIDTH * SCREEN_HEIGHT * 4);
let previewImage = null;

function getPreviewImage() {
  if (!previewImage) previewImage = new ImageData(previewBuffer, SCREEN_WIDTH, SCREEN_HEIGHT);
  return previewImage;
}

function setDeviceStatus(text) {
  $('device-status').textContent = text;
}

function setUploadStatus(text) {
  $('upload-status').textContent = text;
}

function readFit() {
  return $('fit').value;
}

function readBackground() {
  const value = ($('background').value || '#000000').replace('#', '');
  const number = Number.parseInt(value.length === 3
    ? value.split('').map((part) => part + part).join('')
    : value, 16);
  if (!Number.isFinite(number)) return [0, 0, 0];
  return [(number >> 16) & 255, (number >> 8) & 255, number & 255];
}

function readBudget() {
  return screenGifBudget(freeBytes, Number($('budget').value));
}

function buildMedia(budgetBytes) {
  if (source.kind === 'image') {
    const bytes = encodeScreenImage(source.frames[0].rgba);
    return { kind: 'image', bytes, budgetBytes, fits: bytes.length <= budgetBytes };
  }
  const built = buildAnimation(source.frames, {
    fps: Number($('fps').value),
    colors: Number($('colors').value) || 256,
    dither: $('dither').checked,
    budgetBytes,
  });
  return { ...built, bytes: built.gif, kind: 'gif' };
}

function updateMediaControls() {
  const kind = source?.kind;
  for (const id of ['gif-settings', 'color-settings', 'dither-settings', 'play']) {
    $(id).hidden = kind !== 'gif';
  }
  $('convert').textContent = kind === 'image' ? '生成屏幕图片'
    : kind === 'gif' ? '生成屏幕 GIF' : '生成屏幕素材';
  updateSlotNote();
}

function formatSpeed(bytesPerSecond) {
  if (!Number.isFinite(bytesPerSecond) || bytesPerSecond <= 0) return '—';
  if (bytesPerSecond >= 1024 * 1024) return `${(bytesPerSecond / 1024 / 1024).toFixed(2)} MiB/s`;
  return `${(bytesPerSecond / 1024).toFixed(1)} KiB/s`;
}

function update() {
  $('connect').disabled = busy;
  $('refresh').disabled = busy || !app;
  $('convert').disabled = busy || !source;
  $('upload').disabled = busy || !app || !generated || freeBytes === 0 || !$('confirm').checked;
  $('restore').disabled = busy || !app;
  $('file').disabled = busy;
  for (const id of ['fit', 'background', 'fps', 'colors', 'dither', 'budget', 'slot']) {
    $(id).disabled = busy;
  }
  $('confirm').disabled = busy || !app;
  updateMediaControls();
}

function drawBlack() {
  previewBuffer.fill(0);
  const ctx = $('preview').getContext('2d');
  ctx.putImageData(getPreviewImage(), 0, 0);
}

function drawPreview() {
  if (!preview.frames.length) {
    drawBlack();
    return;
  }
  const index = Math.min(preview.index, preview.frames.length - 1);
  if (preview.palette) {
    const indices = preview.frames[index];
    const palette = preview.palette;
    for (let pixel = 0, at = 0; pixel < indices.length; pixel++, at += 4) {
      const color = indices[pixel] * 3;
      previewBuffer[at] = palette[color];
      previewBuffer[at + 1] = palette[color + 1];
      previewBuffer[at + 2] = palette[color + 2];
      previewBuffer[at + 3] = 255;
    }
  } else {
    previewBuffer.set(preview.frames[index].rgba);
  }
  const ctx = $('preview').getContext('2d');
  ctx.putImageData(getPreviewImage(), 0, 0);
  $('frame-label').textContent = `帧 ${index + 1} / ${preview.frames.length} · 320×172`;
}

function startPreviewLoop() {
  cancelAnimationFrame(preview.raf);
  preview.last = 0;
  preview.acc = 0;
  const tick = (timestamp) => {
    if (!preview.playing || !preview.frames.length) {
      preview.last = timestamp;
      preview.raf = requestAnimationFrame(tick);
      return;
    }
    if (preview.last) preview.acc += timestamp - preview.last;
    preview.last = timestamp;
    const previous = preview.index;
    for (let guard = 0; guard < 12; guard++) {
      const delay = Math.max(20, preview.delays[preview.index] || 100);
      if (preview.acc < delay) break;
      preview.acc -= delay;
      preview.index = (preview.index + 1) % preview.frames.length;
    }
    if (preview.index !== previous) drawPreview();
    preview.raf = requestAnimationFrame(tick);
  };
  preview.raf = requestAnimationFrame(tick);
}

function setPreviewSource() {
  preview.frames = source ? source.frames : [];
  preview.delays = source ? source.frames.map((frame) => frame.delayMs) : [];
  preview.palette = null;
  preview.index = 0;
  preview.acc = 0;
  drawPreview();
}

function setPreviewGenerated() {
  if (!generated || generated.kind==='image') {
    setPreviewSource();
    return;
  }
  preview.frames = generated.indices;
  preview.delays = generated.frames.map((frame) => frame.delayMs);
  preview.palette = generated.palette;
  preview.index = 0;
  preview.acc = 0;
  drawPreview();
}

function renderDevice(info) {
  $('info-device').textContent = 'VID 0x36B0 · PID 0x3075';
  $('info-protocol').textContent = info.cap === IPS_CAP
    ? '0x5536（IPS）'
    : info.cap == null ? '未返回' : `0x${info.cap.toString(16).toUpperCase()}`;
  if (info.protocol === CAT_PROTOCOL) {
    const revision = info.revision == null ? '' : ` ${info.revision.toString(16).toUpperCase()}`;
    $('info-revision').textContent = `打字猫${revision}`;
  } else if (info.revision != null) {
    $('info-revision').textContent = `0x${info.revision.toString(16).toUpperCase().padStart(4, '0')}`;
  } else {
    $('info-revision').textContent = '未返回';
  }
  $('info-total').textContent = formatBytes(summary.total);
  $('device-info').hidden = false;
  $('file-panel').hidden = false;
  if (info.active === 1) {
    setDeviceStatus('已连接。屏幕正在显示打字猫（动画接管中）；上传前请先切到其它槽位，避免暂停失败。');
  } else if (info.cap !== IPS_CAP) {
    setDeviceStatus('已连接，但屏幕没有返回预期的 IPS 协议字段；仍可尝试读取文件列表和写入，出错时请重新读取。');
  } else {
    setDeviceStatus('已连接。可以读取槽位、选择 GIF 并上传。');
  }
}

function renderFiles() {
  const body = $('file-list');
  body.replaceChildren();
  const rows = [...files];
  const order = (name) => {
    const slot = GIF_SLOTS.findIndex((item) => name===slotFileName(item) || name===slotFileName(item,'image'));
    if (slot >= 0) return slot;
    if (name === 'CAT.BIN') return 10;
    return 20;
  };
  rows.sort((a, b) => order(a.name) - order(b.name) || a.name.localeCompare(b.name));
  if (!rows.length) {
    const row = document.createElement('tr');
    const cell = document.createElement('td');
    cell.colSpan = 3;
    cell.className = 'file-empty';
    cell.textContent = '未读取到屏幕文件。';
    row.append(cell);
    body.append(row);
  } else {
    for (const file of rows) {
      const row = document.createElement('tr');
      const name = document.createElement('td');
      name.textContent = file.name;
      name.className = 'mono';
      const size = document.createElement('td');
      size.textContent = formatBytes(file.bytes);
      const slot = document.createElement('td');
      const index = GIF_SLOTS.findIndex((item) => file.name===slotFileName(item) || file.name===slotFileName(item,'image'));
      slot.textContent = index >= 0 ? GIF_SLOTS[index] : file.name === 'CAT.BIN' ? '打字猫素材' : '—';
      row.append(name, size, slot);
      body.append(row);
    }
  }
  $('info-total').textContent = formatBytes(summary.total);
  renderBudget();
  const missing = GIF_SLOTS.filter((slot) => !summary.slots[slot]);
  const parts = [`屏幕文件合计 ${formatBytes(summary.total)}（${summary.count} 个）`];
  parts.push(summary.hasCat ? 'CAT.BIN 存在（约 597 KiB）' : '未找到 CAT.BIN');
  parts.push(missing.length ? `未找到 ${missing.join(' / ')}，可能该槽位未使用` : 'S1–S4 文件齐全');
  $('capacity-note').textContent = parts.join('；') + '。';
  updateSlotNote();
  update();
}

function renderBudget() {
  $('info-free').textContent = freeBytes === null ? '当前屏幕版本未返回' : formatBytes(freeBytes);
  const limit = readBudget();
  $('budget-note').textContent = freeBytes === null
    ? `未读取到剩余空间。自动模式暂按传输上限 ${formatBytes(MAX_SCREEN_FILE)} 转换，屏幕报告空间不足时再压缩。`
    : `设备剩余 ${formatBytes(freeBytes)}，本次转换预算 ${formatBytes(limit)}。`;
}

async function refreshCapacity() {
  freeBytes = await readScreenFreeBytes(app, revision).catch(() => null);
  renderBudget();
}

function updateSlotNote() {
  const slot = $('slot').value;
  const exists = Boolean(summary.slots[slot]);
  const description = SLOT_DESCRIPTIONS[slot] || '';
  const target = source ? `将写入 ${slotFileName(slot, source.kind)}。 ` : '';
  $('slot-note').textContent = `${target}${description}${app ? (exists ? ' 当前屏幕已有该文件。' : ' 当前屏幕没有该文件。') : ''}`;
}

async function connect() {
  if (busy) return;
  busy = true;
  update();
  setDeviceStatus('正在打开设备选择器…');
  try {
    if (app) {
      await app.close().catch(() => {});
      app = null;
    }
    revision = null;
    freeBytes = null;
    app = await AppClient.connect();
    revision = await app.queryIps(18).catch(() => null);
    const cap = revision === null ? null : await app.queryIps(0).catch(() => null);
    const protocol = revision === null ? null : await app.queryIps(13).catch(() => null);
    const active = revision === null ? null : await app.queryIps(7).catch(() => null);
    let listError = null;
    try {
      files = await readScreenFiles(app);
    } catch (error) {
      files = [];
      listError = error;
    }
    summary = summarizeFiles(files);
    await refreshCapacity();
    renderDevice({cap, revision, protocol, active});
    renderFiles();
    if (listError) setDeviceStatus(`已连接，但文件列表读取失败：${listError.message}。可以点“刷新文件列表”重试。`);
  } catch (error) {
    app = null;
    revision = null;
    freeBytes = null;
    summary = {slots: {}, total: 0, hasCat: false, count: 0};
    files = [];
    setDeviceStatus(`连接失败：${error.message}`);
    $('device-info').hidden = true;
    $('file-panel').hidden = true;
  } finally {
    busy = false;
    update();
    if (source) scheduleConvert(0);
  }
}

async function refreshFiles() {
  if (!app) throw Error('尚未连接屏幕');
  files = await readScreenFiles(app);
  summary = summarizeFiles(files);
  await refreshCapacity();
  renderFiles();
}

async function decodeSourceBytes(bytes, kind, name) {
  const fit = readFit();
  const background = readBackground();
  if (kind === 'gif') {
    const decoded = decodeGifToFrames(bytes, {
      width: SCREEN_WIDTH,
      height: SCREEN_HEIGHT,
      fit,
      background,
      maxFrames: 400,
    });
    return {
      ...decoded,
      bytes,
      kind,
      name,
      fit,
      background,
    };
  }
  const blob = new Blob([bytes]);
  let bitmap;
  if (typeof createImageBitmap === 'function') {
    bitmap = await createImageBitmap(blob);
  } else {
    bitmap = await new Promise((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(Error('图片解码失败'));
      image.src = URL.createObjectURL(blob);
    });
  }
  const width = bitmap.width || bitmap.naturalWidth;
  const height = bitmap.height || bitmap.naturalHeight;
  if (!width || !height) throw Error('图片尺寸无效');
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  if (!context) throw Error('无法创建图片画布');
  context.drawImage(bitmap, 0, 0);
  const pixels = context.getImageData(0, 0, width, height).data;
  const rgba = scaleRgba(pixels, width, height, SCREEN_WIDTH, SCREEN_HEIGHT, fit, background);
  bitmap.close?.();
  return {
    bytes,
    kind,
    name,
    sourceWidth: width,
    sourceHeight: height,
    sourceFrames: 1,
    loop: 0,
    frames: [{rgba, delayMs: 1000}],
    durationMs: 1000,
    truncated: false,
    fit,
    background,
  };
}

async function chooseFile(file) {
  if (!file || busy) return;
  if (file.size > MAX_INPUT_BYTES) {
    setUploadStatus(`文件过大：${formatBytes(file.size)}，上限 ${formatBytes(MAX_INPUT_BYTES)}。`);
    return;
  }
  busy = true;
  update();
  setUploadStatus('正在解析文件…');
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const isGif = bytes.length >= 6 &&
      bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 &&
      bytes[3] === 0x38 && (bytes[4] === 0x37 || bytes[4] === 0x39) && bytes[5] === 0x61;
    const kind = isGif ? 'gif' : 'image';
    if (source?.kind !== kind) $('confirm').checked = false;
    source = await decodeSourceBytes(bytes, kind, file.name);
    generated = null;
    const details = source.kind === 'gif'
      ? `${source.name} · ${source.sourceWidth}×${source.sourceHeight} · ${source.sourceFrames} 帧 · ${formatDuration(source.durationMs)}`
      : `${source.name} · ${source.sourceWidth}×${source.sourceHeight} · 静态图片`;
    $('source-info').textContent = `${details}${source.sourceWidth > SCREEN_WIDTH || source.sourceHeight > SCREEN_HEIGHT ? `。已按“${$('fit').selectedOptions[0].textContent}”缩放到 320×172。` : ''}${source.truncated ? ' 帧数过多，已只保留前 400 帧。' : ''}`;
    setPreviewSource();
    updateOutput();
    update();
    busy = false;
    await convert();
  } catch (error) {
    source = null;
    generated = null;
    $('source-info').textContent = `无法读取：${error.message}`;
    setUploadStatus(`无法读取文件：${error.message}`);
    setPreviewSource();
    updateOutput();
  } finally {
    busy = false;
    update();
  }
}

async function rebuildSource() {
  if (!source || busy) return;
  busy = true;
  update();
  try {
    const rebuilt = await decodeSourceBytes(source.bytes, source.kind, source.name);
    source = rebuilt;
    generated = null;
    setPreviewSource();
    updateOutput();
    busy = false;
    await convert();
  } catch (error) {
    setUploadStatus(`重新缩放失败：${error.message}`);
  } finally {
    busy = false;
    update();
  }
}

function updateOutput() {
  if (!generated) {
    $('output-info').textContent = '尚未生成。选择文件后会自动生成一版。';
    $('output-size').textContent = '—';
    $('output-frames').textContent = '—';
    $('output-duration').textContent = '—';
    $('budget-warning').hidden = true;
    return;
  }
  if (generated.kind==='image') {
    $('output-info').textContent = '320×172 · 原厂 RGB565 静态图片';
    $('output-size').textContent = `文件 ${formatBytes(generated.bytes.length)}`;
    $('output-frames').textContent = '静态';
    $('output-duration').textContent = '—';
    $('budget-warning').hidden = generated.fits;
    if (!generated.fits) $('budget-warning').textContent = '静态图片大小固定。请释放空间或取消手动预算。';
    return;
  }
  const budgetText = formatBytes(generated.budgetBytes);
  const notes = [];
  if (generated.decimated) notes.push('预算不足，已减少部分动作帧');
  if ($('dither').checked && !generated.dither) notes.push('已关闭抖动以保留动作帧');
  if (generated.sourceTruncated) notes.push('源文件帧数过多，已截断');
  $('output-info').textContent = `${generated.frames.length} 帧 · ${generated.colorCount} 色 · ${generated.fits ? '已放入' : '超出'} ${budgetText} 预算${notes.length ? `（${notes.join('，')}）` : ''}。`;
  $('output-size').textContent = `文件 ${formatBytes(generated.bytes.length)}`;
  $('output-frames').textContent = generated.frames.length>1
    ? `${generated.frames.length} 帧 · 编码 ${generated.encodedFps.toFixed(1)} 帧/秒`
    : '单帧';
  $('output-duration').textContent = `时长 ${formatDuration(generated.durationMs)}`;
  const over = !generated.fits;
  $('budget-warning').hidden = !over;
  if (over) {
    $('budget-warning').textContent = `当前输出 ${formatBytes(generated.bytes.length)}，超过 ${budgetText} 预算。请释放屏幕空间，或缩短动画后再上传。`;
  }
}

async function convert() {
  if (!source || busy) return;
  busy = true;
  update();
  setUploadStatus('正在生成屏幕素材…');
  await new Promise((resolve) => setTimeout(resolve, 30));
  try {
    const built = buildMedia(readBudget());
    generated = built;
    updateOutput();
    setPreviewGenerated();
    setUploadStatus(built.fits
      ? `已生成 ${formatBytes(built.bytes.length)}。可以上传到屏幕。`
      : `已生成 ${formatBytes(built.bytes.length)}，超过可用预算。`);
  } catch (error) {
    generated = null;
    updateOutput();
    setUploadStatus(`生成失败：${error.message}`);
  } finally {
    busy = false;
    update();
  }
}

function scheduleConvert(delay = 260) {
  clearTimeout(convertTimer);
  convertTimer = setTimeout(() => {
    if (source && !busy) convert();
  }, delay);
}

function scheduleRebuild(delay = 260) {
  clearTimeout(rebuildTimer);
  rebuildTimer = setTimeout(() => {
    if (source && !busy) rebuildSource();
  }, delay);
}

async function upload() {
  if (!app || !generated) return;
  if (!$('confirm').checked) {
    setUploadStatus('请先勾选确认。');
    return;
  }
  const slot = $('slot').value;
  const fileName = slotFileName(slot,source.kind);
  let bytes;
  let budget;
  let attempt = 0;
  busy = true;
  update();
  $('progress').value = 0;
  const started = performance.now();
  try {
    await refreshCapacity();
    budget = readBudget();
    if (!budget) throw Error('屏幕没有可用空间。');
    if (generated.budgetBytes !== budget) {
      setUploadStatus('正在按当前剩余空间重新转换…');
      await new Promise(resolve => setTimeout(resolve, 30));
      generated = buildMedia(budget);
      updateOutput();
      setPreviewGenerated();
    }
    bytes = generated.bytes;
    if (!generated.fits) throw Error('素材超过当前可用预算。');
    for (;;) {
      try {
        await uploadScreenFile(app, {
          name: fileName,
          bytes,
          pollMs: 8,
          stage: (stage) => {
            if (stage === 'pause') setUploadStatus('正在暂停屏幕动画…');
            if (stage === 'begin') setUploadStatus(`正在准备写入 ${fileName}…`);
            if (stage === 'verify') setUploadStatus('正在提交文件校验…');
          },
          progress: (ratio, sent, total) => {
            $('progress').value = Math.min(1, ratio);
            const elapsed = Math.max(0.001, (performance.now() - started) / 1000);
            const speed = sent / elapsed;
            const remaining = speed > 0 ? (total - sent) / speed : 0;
            setUploadStatus(`正在写入 ${fileName} · ${Math.floor(ratio * 100)}% · ${formatBytes(sent)} / ${formatBytes(total)} · ${formatSpeed(speed)} · 剩余约 ${Math.ceil(remaining)} 秒`);
          },
        });
        break;
      } catch (error) {
        if (error?.status === 4 && source && attempt < 2) {
          const measured = error.freeBytes;
          const smaller = Number.isInteger(measured)
            ? measured
            : Math.max(1, Math.floor(Math.min(budget, bytes.length) * 0.55 / 1024)) * 1024;
          if (Number.isInteger(measured)) {
            freeBytes = measured;
            renderBudget();
          }
          if (source.kind!=='gif' || !smaller || smaller >= budget) throw error;
          attempt++;
          budget = smaller;
          setUploadStatus(`屏幕空间不足，按 ${formatBytes(budget)} 重新压缩后重试（${attempt}/2）…`);
          await new Promise((resolve) => setTimeout(resolve, 350));
          const built = buildMedia(budget);
          if (!built.fits) throw error;
          generated = built;
          bytes = built.bytes;
          updateOutput();
          setPreviewGenerated();
          $('progress').value = 0;
          continue;
        }
        throw error;
      }
    }
    $('progress').value = 1;
    setUploadStatus('写入完成，正在核对文件列表…');
    await new Promise((resolve) => setTimeout(resolve, 500));
    try {
      await refreshFiles();
      const row = files.find((file) => file.name === fileName.toUpperCase());
      if (!row) {
        setUploadStatus(`已写入 ${fileName}，但文件列表里没有找到它。请点“刷新文件列表”核对；如果仍看不到，检查屏幕空间后重试。`);
      } else if (row.bytes !== bytes.length) {
        setUploadStatus(`已写入 ${fileName}，但设备报告 ${formatBytes(row.bytes)}（本地 ${formatBytes(bytes.length)}）。请重新读取设备核对。`);
      } else {
        setUploadStatus(`已写入 ${fileName}（${formatBytes(bytes.length)}）。在键盘上切到 ${slot}；如果已经在该槽位，先切走再切回。`);
      }
    } catch (error) {
      setUploadStatus(`已写入 ${fileName}，但文件列表核对失败：${error.message}。切到 ${slot} 后点“刷新文件列表”。`);
    }
    $('confirm').checked = false;
  } catch (error) {
    $('progress').value = 0;
    if (error?.status === 2) {
      setUploadStatus('屏幕拒绝了暂停指令（状态 2）。请先在键盘上切到其它槽位，或重新插拔 USB 后再试。');
    } else if (error?.status) {
      setUploadStatus(`写入失败：${statusText(error.status)}（状态 ${error.status}）。`);
    } else {
      setUploadStatus(`写入失败：${error.message}`);
    }
  } finally {
    busy = false;
    update();
  }
}

async function restoreCat() {
  if (!app) return;
  if (!window.confirm('把 S1 恢复成打字猫标记画面？这会覆盖当前 S1.GIF；CAT.BIN 不会被改动。')) return;
  busy = true;
  update();
  $('progress').value = 0;
  try {
    const response = await fetch('../images/link-screen/S1.GIF', {cache: 'no-store'});
    if (!response.ok) throw Error('安装包里缺少 images/link-screen/S1.GIF');
    const bytes = new Uint8Array(await response.arrayBuffer());
    setUploadStatus('正在写入打字猫 S1 标记画面…');
    await uploadScreenFile(app, {
      name: slotFileName('S1'),
      bytes,
      pollMs: 8,
      progress: (ratio) => {
        $('progress').value = ratio;
      },
    });
    $('progress').value = 1;
    await refreshFiles().catch(() => {});
    if (summary.hasCat) {
      setUploadStatus('S1 已恢复为打字猫标记画面。切到 S1（或先切走再切回）检查打字猫。');
    } else {
      setUploadStatus('S1 已恢复为标记画面，但没有找到 CAT.BIN；请用打字猫工作台上传默认素材后才会显示动画。');
    }
  } catch (error) {
    setUploadStatus(`恢复失败：${error.status ? statusText(error.status) : error.message}`);
    $('progress').value = 0;
  } finally {
    busy = false;
    update();
  }
}

function resetParameters() {
  $('fit').value = 'contain';
  $('background').value = '#000000';
  $('fps').value = '0';
  $('colors').value = '256';
  $('dither').checked = false;
  $('budget').value = '';
  renderBudget();
  if (source) scheduleRebuild(0);
}

function bindEvents() {
  $('connect').addEventListener('click', connect);
  $('refresh').addEventListener('click', () => {
    if (busy) return;
    busy = true;
    update();
    setUploadStatus('正在刷新文件列表…');
    refreshFiles()
      .then(() => setUploadStatus('文件列表已刷新。'))
      .catch((error) => setUploadStatus(`刷新失败：${error.message}`))
      .finally(() => {
        busy = false;
        update();
        if (source) scheduleConvert(0);
      });
  });
  $('file').addEventListener('change', () => {
    const file = $('file').files?.[0];
    $('file').value = '';
    if (file) chooseFile(file);
  });
  const dropzone = $('dropzone');
  dropzone.addEventListener('dragover', (event) => {
    event.preventDefault();
    dropzone.classList.add('dragging');
  });
  dropzone.addEventListener('dragleave', () => dropzone.classList.remove('dragging'));
  dropzone.addEventListener('drop', (event) => {
    event.preventDefault();
    dropzone.classList.remove('dragging');
    const file = event.dataTransfer?.files?.[0];
    if (file) chooseFile(file);
  });
  $('convert').addEventListener('click', () => convert());
  $('reset').addEventListener('click', resetParameters);
  $('play').addEventListener('click', () => {
    preview.playing = !preview.playing;
    $('play').textContent = preview.playing ? '暂停' : '播放';
    preview.last = 0;
  });
  $('fit').addEventListener('change', () => scheduleRebuild(0));
  $('background').addEventListener('change', () => scheduleRebuild(0));
  $('fps').addEventListener('change', () => scheduleConvert(0));
  $('colors').addEventListener('change', () => scheduleConvert(0));
  $('dither').addEventListener('change', () => scheduleConvert(0));
  $('budget').addEventListener('change', () => {
    renderBudget();
    scheduleConvert(0);
  });
  $('slot').addEventListener('change', () => {
    updateSlotNote();
    update();
  });
  $('confirm').addEventListener('change', update);
  $('upload').addEventListener('click', upload);
  $('restore').addEventListener('click', restoreCat);
  window.addEventListener('beforeunload', () => {
    cancelAnimationFrame(preview.raf);
    try {
      app?.close?.();
    } catch {}
  });
}

function init() {
  bindEvents();
  drawBlack();
  startPreviewLoop();
  updateSlotNote();
  renderBudget();
  updateOutput();
  update();
  if (!globalThis.navigator?.hid) {
    $('connect').disabled = true;
    setDeviceStatus('当前浏览器不支持 WebHID。请用桌面版 Chrome 或 Edge，并通过 localhost 打开本页。');
  } else if (!window.isSecureContext) {
    setDeviceStatus('当前页面不是安全上下文。请用 01-Start.cmd / 04-Media-Upload.cmd 启动本地服务后通过 127.0.0.1 打开。');
  } else {
    setDeviceStatus('尚未连接。请先读取设备。');
  }
}

init();
