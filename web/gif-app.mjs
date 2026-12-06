// SPDX-License-Identifier: MIT
// Rainy75 V2 custom GIF uploader: WebHID screen file transfer + browser-side
// GIF conversion. The page is served locally by tools/gif_portable.py.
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
  uploadScreenFile,
  readScreenFiles,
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
  const value = Number($('budget').value);
  if (!Number.isFinite(value) || value <= 0) return 384 * 1024;
  return Math.max(32, Math.min(4096, Math.round(value))) * 1024;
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
  $('upload').disabled = busy || !app || !generated || !$('confirm').checked;
  $('restore').disabled = busy || !app;
  $('file').disabled = busy;
  for (const id of ['fit', 'background', 'fps', 'colors', 'dither', 'budget', 'slot']) {
    $(id).disabled = busy;
  }
  $('confirm').disabled = busy || !app;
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
    const delay = Math.max(20, preview.delays[preview.index] || 100);
    let guard = 0;
    while (preview.acc >= delay && guard++ < 12) {
      preview.acc -= delay;
      preview.index = (preview.index + 1) % preview.frames.length;
    }
    drawPreview();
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
  if (!generated) {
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
    const slot = GIF_SLOTS.findIndex((item) => `${item}.GIF` === name);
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
      const index = GIF_SLOTS.findIndex((item) => `${item}.GIF` === file.name);
      slot.textContent = index >= 0 ? GIF_SLOTS[index] : file.name === 'CAT.BIN' ? '打字猫素材' : '—';
      row.append(name, size, slot);
      body.append(row);
    }
  }
  $('info-total').textContent = formatBytes(summary.total);
  const missing = GIF_SLOTS.filter((slot) => !summary.slots[slot]);
  const parts = [`屏幕文件合计 ${formatBytes(summary.total)}（${summary.count} 个）`];
  parts.push(summary.hasCat ? 'CAT.BIN 存在（约 597 KiB）' : '未找到 CAT.BIN');
  parts.push(missing.length ? `未找到 ${missing.join(' / ')}，可能该槽位未使用` : 'S1–S4 文件齐全');
  $('capacity-note').textContent = parts.join('；') + '。';
  updateSlotNote();
  update();
}

function updateSlotNote() {
  const slot = $('slot').value;
  const exists = Boolean(summary.slots[slot]);
  const description = SLOT_DESCRIPTIONS[slot] || '';
  $('slot-note').textContent = `${description}${app ? (exists ? ' 当前屏幕已有该文件。' : ' 当前屏幕没有该文件。') : ''}`;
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
    app = await AppClient.connect();
    const [cap, revision, protocol, active] = await Promise.all([
      app.queryIps(0).catch(() => null),
      app.queryIps(18).catch(() => null),
      app.queryIps(13).catch(() => null),
      app.queryIps(7).catch(() => null),
    ]);
    let listError = null;
    try {
      files = await readScreenFiles(app);
    } catch (error) {
      files = [];
      listError = error;
    }
    summary = summarizeFiles(files);
    renderDevice({cap, revision, protocol, active});
    renderFiles();
    if (listError) setDeviceStatus(`已连接，但文件列表读取失败：${listError.message}。可以点“刷新文件列表”重试。`);
  } catch (error) {
    app = null;
    summary = {slots: {}, total: 0, hasCat: false, count: 0};
    files = [];
    setDeviceStatus(`连接失败：${error.message}`);
    $('device-info').hidden = true;
    $('file-panel').hidden = true;
  } finally {
    busy = false;
    update();
  }
}

async function refreshFiles() {
  if (!app) throw Error('尚未连接屏幕');
  files = await readScreenFiles(app);
  summary = summarizeFiles(files);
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
    source = await decodeSourceBytes(bytes, isGif ? 'gif' : 'image', file.name);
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
    drawBlack();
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
  const budgetKiB = Math.round(generated.budgetBytes / 1024);
  const notes = [];
  if (generated.decimated) notes.push('为放入预算已抽稀帧');
  if (generated.sourceTruncated) notes.push('源文件帧数过多，已截断');
  $('output-info').textContent = `${generated.frames.length} 帧 · ${generated.colorCount} 色 · ${generated.fits ? '已放入' : '超出'} ${budgetKiB} KiB 预算${notes.length ? `（${notes.join('，')}）` : ''}。`;
  $('output-size').textContent = `文件 ${formatBytes(generated.gif.length)}`;
  $('output-frames').textContent = `帧数 ${generated.frames.length}`;
  $('output-duration').textContent = `时长 ${formatDuration(generated.durationMs)}`;
  const over = !generated.fits;
  $('budget-warning').hidden = !over;
  if (over) {
    $('budget-warning').textContent = `当前输出 ${formatBytes(generated.gif.length)}，超过 ${budgetKiB} KiB 预算。仍然可以上传；如果屏幕返回空间不足，网页会自动再压缩重试，也可以先调低帧率、颜色数或预算。`;
  }
}

async function convert() {
  if (!source || busy) return;
  busy = true;
  update();
  setUploadStatus('正在生成屏幕 GIF…');
  await new Promise((resolve) => setTimeout(resolve, 30));
  try {
    const built = buildAnimation(source.frames, {
      fps: Number($('fps').value) || 15,
      colors: Number($('colors').value) || 256,
      dither: $('dither').checked,
      budgetBytes: readBudget(),
    });
    generated = built;
    updateOutput();
    setPreviewGenerated();
    setUploadStatus(built.fits
      ? `已生成 ${formatBytes(built.gif.length)}。可以上传到屏幕。`
      : `已生成 ${formatBytes(built.gif.length)}，超过预算。可以上传重试或先调低参数。`);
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
  const fileName = slotFileName(slot);
  let bytes = generated.gif;
  let budget = readBudget();
  let attempt = 0;
  busy = true;
  update();
  $('progress').value = 0;
  const started = performance.now();
  try {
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
          attempt++;
          budget = Math.max(64 * 1024, Math.floor(budget * 0.55));
          $('budget').value = Math.round(budget / 1024);
          setUploadStatus(`屏幕空间不足，自动压缩到 ${Math.round(budget / 1024)} KiB 后重试（${attempt}/2）…`);
          await new Promise((resolve) => setTimeout(resolve, 350));
          const built = buildAnimation(source.frames, {
            fps: Number($('fps').value) || 15,
            colors: Number($('colors').value) || 256,
            dither: $('dither').checked,
            budgetBytes: budget,
          });
          generated = built;
          bytes = built.gif;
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
    const response = await fetch('../images/screen/S1.GIF', {cache: 'no-store'});
    if (!response.ok) throw Error('安装包里缺少 images/screen/S1.GIF');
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
  $('fps').value = '15';
  $('colors').value = '256';
  $('dither').checked = false;
  $('budget').value = '384';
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
  $('budget').addEventListener('change', () => scheduleConvert(0));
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
  updateOutput();
  update();
  if (!globalThis.navigator?.hid) {
    $('connect').disabled = true;
    setDeviceStatus('当前浏览器不支持 WebHID。请用桌面版 Chrome 或 Edge，并通过 localhost 打开本页。');
  } else if (!window.isSecureContext) {
    setDeviceStatus('当前页面不是安全上下文。请用 01-Start.cmd / 04-GIF-Upload.cmd 启动本地服务后通过 127.0.0.1 打开。');
  } else {
    setDeviceStatus('尚未连接。请先读取设备。');
  }
}

init();
