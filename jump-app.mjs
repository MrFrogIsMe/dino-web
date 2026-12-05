// Browser side of the jump test: camera -> 40x60 gray -> silhouette -> row spans -> head detector -> UI.
import {
  WIDTH, HEIGHT, DEFAULT_CONFIG, averageFrames, initialState, measureSpans, silhouette, step, toGray,
} from './jump-core.mjs?v=4';
import { REQUEST_OPTIONS } from './echo-core.mjs?v=6';
import { encodeFrame, parseAnswers, rowSpans } from './frame-core.mjs?v=3';

const BG_FRAMES = 15;
const COUNTDOWN_S = 3;
const HISTORY = 150;     // chart length, about 5 s at 30 fps
const LOG_LIMIT = 18000; // CSV rows kept, about 10 min at 30 fps
const SCALE = 6;         // silhouette canvas is 240 x 360
const MAX_IN_FLIGHT = 4;     // frames sent but not answered by the FPGA yet
const IN_FLIGHT_TIMEOUT = 1000;
// The camera faces the player, so flip the spans left to right: on the big screen the
// silhouette moves like a mirror image. Only the drawing changes; detection does not care.
const MIRROR = true;
const PHASE_TEXT = { NO_PERSON: '畫面裡沒有人', CALIBRATING: '校正站姿中', STANDING: '站立', AIRBORNE: '跳起' };

const $ = (id) => document.getElementById(id);
const video = $('video');
const sil = $('sil').getContext('2d');
const chart = $('chart').getContext('2d');
const grab = document.createElement('canvas');
grab.width = WIDTH;
grab.height = HEIGHT;
const grabCtx = grab.getContext('2d', { willReadFrequently: true });

let stream = null;
let facing = 'environment';
let loopId = 0;
let background = null;
let bgFrames = null;  // array while collecting the background
let detector = initialState();
let history = [];
let log = [];
let frameTimes = [];
let flashTimer = 0;
let link = null;            // { port, reader, writer }
let inFlight = [];          // send times of frames the FPGA has not answered
let linkStats = { sent: 0, skipped: 0, ack: 0, nak: 0, lost: 0, noise: 0, captures: 0, rtts: [], times: [] };

const config = () => ({ ...DEFAULT_CONFIG, marginRows: Number($('rise').value) });
const threshold = () => Number($('threshold').value);

function setStatus(text) {
  $('status').textContent = text;
}

function stopCamera() {
  loopId += 1;
  if (stream) stream.getTracks().forEach((t) => t.stop());
  stream = null;
  video.srcObject = null;
  bgFrames = null;
  $('bg').disabled = true;
  $('stop').disabled = true;
}

function closeCamera() {
  stopCamera();
  background = null;
  detector = initialState();
  setStatus('相機已關');
}

async function startCamera() {
  stopCamera();
  if (!navigator.mediaDevices?.getUserMedia) {
    setStatus('這個瀏覽器不能開相機（需要 HTTPS 和支援 getUserMedia 的瀏覽器）');
    return;
  }
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: facing, width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 30 } },
    });
    video.srcObject = stream;
    await video.play();
    const mirror = facing === 'user';
    video.classList.toggle('mirror', mirror);
    $('sil').classList.toggle('mirror', mirror);
    background = null;
    detector = initialState();
    $('bg').disabled = false;
    $('stop').disabled = false;
    setStatus(`${facing === 'user' ? '前' : '後'}鏡頭已開。按擷取背景，然後離開畫面。`);
    runLoop(loopId);
  } catch (error) {
    setStatus(`相機啟動失敗：${error.name} ${error.message}`);
  }
}

function runLoop(id) {
  const next = () => {
    if (id !== loopId) return;
    if (video.requestVideoFrameCallback) video.requestVideoFrameCallback(tick);
    else requestAnimationFrame(tick);
  };
  const tick = () => {
    if (id !== loopId) return;
    try {
      processFrame();
    } catch (error) {
      setStatus(`處理畫面出錯：${error.message}`);
    }
    next();
  };
  next();
}

// Center-crop the camera image to 2:3 and shrink it to 40x60 gray.
function grabGray() {
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  if (!vw || !vh) return null;
  const target = WIDTH / HEIGHT;
  const sw = vw / vh > target ? vh * target : vw;
  const sh = vw / vh > target ? vh : vw / target;
  grabCtx.drawImage(video, (vw - sw) / 2, (vh - sh) / 2, sw, sh, 0, 0, WIDTH, HEIGHT);
  return toGray(grabCtx.getImageData(0, 0, WIDTH, HEIGHT).data, WIDTH, HEIGHT);
}

// KEY1 on the FPGA: the countdown already ran on the big screen, so start collecting now.
function captureNow() {
  if (bgFrames) return; // already collecting
  if (!stream) {
    setStatus('FPGA 要求擷取背景，但相機還沒開');
    return;
  }
  $('bg').disabled = true;
  bgFrames = [];
  setStatus('FPGA 要求擷取背景：擷取中，不要進入畫面');
}

function captureBackground() {
  $('bg').disabled = true;
  let left = COUNTDOWN_S;
  const countdown = () => {
    if (left > 0) {
      setStatus(`離開畫面，${left} 秒後擷取背景`);
      left -= 1;
      setTimeout(countdown, 1000);
    } else {
      bgFrames = [];
      setStatus('擷取背景中，不要進入畫面');
    }
  };
  countdown();
}

function processFrame() {
  const t0 = performance.now();
  const gray = grabGray();
  if (!gray) return;

  if (bgFrames) {
    bgFrames = [...bgFrames, gray];
    if (bgFrames.length >= BG_FRAMES) {
      background = averageFrames(bgFrames);
      bgFrames = null;
      detector = initialState();
      $('bg').disabled = false;
      setStatus('背景完成。走進畫面站好，約 0.5 秒校正後就可以跳。');
    }
  }
  if (!background) {
    drawGray(gray);
    updateStats(t0, null, null);
    return;
  }

  const mask = silhouette(gray, background, threshold());
  const spans = rowSpans(mask, WIDTH, HEIGHT, MIRROR);
  const m = measureSpans(spans);
  const r = step(detector, m, config());
  detector = r.state;
  if (r.event === 'jump') flash();

  history = [...history, { rise: r.rise, jump: r.event === 'jump' }].slice(-HISTORY);
  if (log.length < LOG_LIMIT) {
    log.push([Math.round(t0), m.count, m.head ?? '', r.rise?.toFixed(3) ?? '', detector.phase, r.event === 'jump' ? 1 : 0]);
  }
  sendFrame(spans);
  drawSilhouette(mask, m, spans);
  drawChart();
  updateStats(t0, m, r.rise);
}

function flash() {
  $('count').textContent = detector.jumps;
  $('count').classList.add('flash');
  clearTimeout(flashTimer);
  flashTimer = setTimeout(() => $('count').classList.remove('flash'), 300);
}

function drawGray(gray) {
  for (let i = 0; i < gray.length; i += 1) {
    const v = gray[i];
    sil.fillStyle = `rgb(${v},${v},${v})`;
    sil.fillRect((i % WIDTH) * SCALE, Math.floor(i / WIDTH) * SCALE, SCALE, SCALE);
  }
}

function hLine(row, color, dashed) {
  if (row === null || !Number.isFinite(row)) return;
  const y = (row + 0.5) * SCALE;
  sil.strokeStyle = color;
  sil.lineWidth = 3;
  sil.setLineDash(dashed ? [10, 8] : []);
  sil.beginPath();
  sil.moveTo(0, y);
  sil.lineTo(WIDTH * SCALE, y);
  sil.stroke();
  sil.setLineDash([]);
}

function drawSilhouette(mask, m, spans) {
  sil.fillStyle = '#111';
  sil.fillRect(0, 0, WIDTH * SCALE, HEIGHT * SCALE);
  // What the FPGA will draw: one span per row. Spans are mirrored (MIRROR),
  // so undo that here to line them up with the mask.
  const mirror = MIRROR;
  sil.fillStyle = 'rgba(66, 133, 244, 0.45)';
  for (let y = 0; y < HEIGHT; y += 1) {
    const l = spans[y * 2];
    const r = spans[y * 2 + 1];
    if (l > 39) continue;
    const left = mirror ? WIDTH - 1 - r : l;
    sil.fillRect(left * SCALE, y * SCALE, (r - l + 1) * SCALE, SCALE);
  }
  sil.fillStyle = '#eee';
  for (let i = 0; i < mask.length; i += 1) {
    if (mask[i]) sil.fillRect((i % WIDTH) * SCALE, Math.floor(i / WIDTH) * SCALE, SCALE, SCALE);
  }
  const ready = detector.phase === 'STANDING' || detector.phase === 'AIRBORNE';
  if (ready) {
    hLine(detector.baseY, '#e53935', false);
    hLine(detector.baseY - config().marginRows, '#fdd835', true);
  }
  hLine(m.head, '#43a047', false);
}

function drawChart() {
  const { width: w, height: h } = chart.canvas;
  const lo = -3;   // head rise in rows
  const hi = 15;
  const yOf = (v) => h - ((v - lo) / (hi - lo)) * h;
  chart.fillStyle = '#111';
  chart.fillRect(0, 0, w, h);
  const guide = (v, color) => {
    chart.strokeStyle = color;
    chart.lineWidth = 1;
    chart.beginPath();
    chart.moveTo(0, yOf(v));
    chart.lineTo(w, yOf(v));
    chart.stroke();
  };
  guide(0, '#666');
  guide(config().marginRows / 2, '#888');
  guide(config().marginRows, '#fdd835');

  const dx = w / (HISTORY - 1);
  chart.strokeStyle = '#e53935';
  chart.lineWidth = 2;
  chart.beginPath();
  history.forEach((p, i) => {
    if (!p.jump) return;
    chart.moveTo(i * dx, 0);
    chart.lineTo(i * dx, h);
  });
  chart.stroke();

  chart.strokeStyle = '#43a047';
  chart.beginPath();
  let pen = false;
  history.forEach((p, i) => {
    const x = i * dx;
    if (p.rise === null) {
      pen = false;
      return;
    }
    const y = yOf(Math.max(lo, Math.min(hi, p.rise)));
    if (pen) chart.lineTo(x, y);
    else chart.moveTo(x, y);
    pen = true;
  });
  chart.stroke();
}

function updateStats(t0, m, rise) {
  const now = performance.now();
  frameTimes = [...frameTimes, now].filter((t) => now - t < 1000);
  const rows = [
    `相機處理速度：${frameTimes.length} fps，每幀 ${(now - t0).toFixed(1)} ms`,
    `狀態：${background ? PHASE_TEXT[detector.phase] : '還沒有背景'}`,
  ];
  rows.push(...linkRows());
  if (m) {
    rows.push(`剪影格數：${m.count} / ${WIDTH * HEIGHT}（${((m.count / (WIDTH * HEIGHT)) * 100).toFixed(0)}%），頭頂第 ${m.head ?? '-'} 列`);
    rows.push(`頭頂上升：${rise === null ? '-' : `${rise.toFixed(1)} 列`}`);
  }
  $('stats').textContent = rows.join('\n');
  $('thresholdVal').textContent = threshold();
  $('riseVal').textContent = `${$('rise').value} 列`;
}

// ---- Bluetooth link to the FPGA (docs/design.md section 9) ----

function linkStatus(text) {
  $('linkStatus').textContent = text;
}

async function connectLink() {
  if (!('serial' in navigator)) {
    linkStatus('這個瀏覽器沒有 Web Serial');
    return;
  }
  // Say which step we are in, so a hang shows where it is stuck (choosing, or opening the port).
  linkStatus('選擇序列埠中…（Mac 選「HC-05 - 已配對」，不要選 cu.HC-05）');
  $('connect').disabled = true;
  let timer = 0;
  try {
    const port = await navigator.serial.requestPort(REQUEST_OPTIONS);
    const info = port.getInfo();
    const name = info.bluetoothServiceClassId ? '藍牙 HC-05' : '序列埠';
    const t0 = performance.now();
    const waited = () => ((performance.now() - t0) / 1000).toFixed(0);
    linkStatus(`已選 ${name}，開啟中…`);
    timer = setInterval(() => linkStatus(`已選 ${name}，開啟中… 已等 ${waited()} 秒（超過 20 秒請重開板子再試）`), 1000);
    await port.open({ baudRate: 115200 });
    clearInterval(timer);
    link = { port, reader: port.readable.getReader(), writer: port.writable.getWriter() };
    inFlight = [];
    linkStats = { sent: 0, skipped: 0, ack: 0, nak: 0, lost: 0, noise: 0, captures: 0, rtts: [], times: [] };
    linkStatus(`已連線（${name}，開啟花 ${waited()} 秒）。還沒擷取背景的話先擷取，之後才會開始送剪影`);
    readAnswers(link);
  } catch (error) {
    clearInterval(timer);
    linkStatus(`連線失敗：${error.name} ${error.message}（Mac 上偶爾要按第二次）`);
  }
  renderLink();
}

async function disconnectLink() {
  const current = link;
  link = null;
  renderLink();
  if (!current) return;
  try {
    await current.reader.cancel().catch(() => {});
    current.reader.releaseLock();
    current.writer.releaseLock();
    await current.port.close();
    linkStatus('已中斷');
  } catch (error) {
    linkStatus(`中斷時出錯：${error.message}`);
  }
}

async function readAnswers(current) {
  let prev = null; // last byte of the previous read, for a CAPTURE pair split across reads
  try {
    for (;;) {
      const { value, done } = await current.reader.read();
      if (done) break;
      const now = performance.now();
      const r = parseAnswers(value, prev);
      prev = r.prev;
      const answered = inFlight.slice(0, r.acks + r.naks);
      inFlight = inFlight.slice(r.acks + r.naks);
      linkStats = {
        ...linkStats,
        ack: linkStats.ack + r.acks,
        nak: linkStats.nak + r.naks,
        noise: linkStats.noise + r.noise,
        captures: linkStats.captures + r.captures,
        rtts: [...linkStats.rtts, ...answered.map((t) => now - t)].slice(-90),
      };
      if (r.captures > 0) captureNow();
    }
  } catch (error) {
    linkStatus(`讀取中斷：${error.message}`);
  }
  if (link === current) disconnectLink();
}

function sendFrame(spans) {
  if (!link) return;
  const now = performance.now();
  const alive = inFlight.filter((t) => now - t < IN_FLIGHT_TIMEOUT);
  linkStats = { ...linkStats, lost: linkStats.lost + inFlight.length - alive.length };
  inFlight = alive;
  if (inFlight.length >= MAX_IN_FLIGHT) {
    linkStats = { ...linkStats, skipped: linkStats.skipped + 1 };
    return;
  }
  inFlight = [...inFlight, now];
  linkStats = {
    ...linkStats,
    sent: linkStats.sent + 1,
    times: [...linkStats.times, now].filter((t) => now - t < 1000),
  };
  link.writer.write(encodeFrame(spans)).catch((error) => linkStatus(`送出失敗：${error.message}`));
}

function renderLink() {
  $('connect').disabled = link !== null;
  $('disconnect').disabled = link === null;
}

function linkRows() {
  if (!link) return [];
  const sorted = [...linkStats.rtts].sort((a, b) => a - b);
  const median = sorted.length ? `${sorted[Math.floor(sorted.length / 2)].toFixed(0)} ms` : '-';
  return [
    `送到 FPGA：${linkStats.times.length} fps，共 ${linkStats.sent} 幀，塞車跳過 ${linkStats.skipped}`,
    `FPGA 回覆：好 ${linkStats.ack}，壞 ${linkStats.nak}，沒回 ${linkStats.lost}，來回中位數 ${median}`,
    `FPGA 叫拍背景 ${linkStats.captures} 次，看不懂的雜訊 ${linkStats.noise} 個 byte`,
  ];
}

function resetCount() {
  detector = Object.freeze({ ...detector, jumps: 0 });
  $('count').textContent = '0';
  history = [];
  log = [];
}

function exportCsv() {
  const header = 'time_ms,cells,head_row,rise_rows,phase,jump';
  const text = [header, ...log.map((r) => r.join(','))].join('\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'text/csv' }));
  a.download = `jump-${new Date().toISOString().replace(/[:.]/g, '-')}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

$('start').addEventListener('click', startCamera);
$('stop').addEventListener('click', closeCamera);
$('flip').addEventListener('click', () => {
  facing = facing === 'environment' ? 'user' : 'environment';
  if (stream) startCamera();
});
$('bg').addEventListener('click', captureBackground);
$('reset').addEventListener('click', resetCount);
$('csv').addEventListener('click', exportCsv);
$('connect').addEventListener('click', connectLink);
$('disconnect').addEventListener('click', disconnectLink);
renderLink();
updateStats(performance.now(), null, null);
