// Browser side of the echo test: Web Serial connection to an HC-05 with TXD wired to RXD.
import {
  REQUEST_OPTIONS, buildPing, countInFlight, parseEcho, splitLines, summarize,
} from './echo-core.mjs?v=6';

// Bump this together with the ?v= in index.html and the import above,
// so phones never mix a cached old file with a new one.
const PAGE_VERSION = 6;
const PING_COUNT = 50;
const STREAM_SECONDS = 10;
const MAX_IN_FLIGHT = 4;      // flow control: frames allowed on the way without an answer (about 130 ms at 30 fps)
const IN_FLIGHT_TIMEOUT = 1000; // ms; an unanswered frame older than this counts as lost
const TIMEOUT_MS = 3000;
const LOG_LIMIT = 200;

const $ = (id) => document.getElementById(id);
const encoder = new TextEncoder();

let session = null; // { port, reader, writer, closed }
let waiting = null; // { expected, resolve }
let busy = false;
let streaming = null; // { size, sentAt, rtts, corrupted } during the stream test

function log(text) {
  const lines = [...$('log').textContent.split('\n').filter(Boolean), text];
  $('log').textContent = `${lines.slice(-LOG_LIMIT).join('\n')}\n`;
  $('log').scrollTop = $('log').scrollHeight;
}

function render() {
  $('connect').disabled = !('serial' in navigator) || session !== null || busy;
  $('disconnect').disabled = session === null || busy;
  $('ping').disabled = session === null || busy;
  $('stream').disabled = session === null || busy;
  $('send').disabled = session === null || busy;
  $('status').textContent = session ? '已連線' : '未連線';
}

function handleLine(line) {
  if (streaming && line.startsWith('#')) {
    const seq = parseEcho(line, streaming.size);
    const at = seq === null ? undefined : streaming.sentAt.get(seq);
    if (at === undefined) {
      streaming.corrupted += 1;
    } else {
      streaming.sentAt.delete(seq);
      streaming.rtts.push(performance.now() - at);
    }
    return;
  }
  if (waiting && line === waiting.expected) {
    waiting.resolve(performance.now());
  } else if (!line.startsWith('#')) {
    log(`收到 ${line.trimEnd()}`);
  }
}

async function readLoop(reader) {
  const decoder = new TextDecoder();
  let rest = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return;
      const split = splitLines(rest, decoder.decode(value, { stream: true }));
      rest = split.rest;
      split.lines.forEach(handleLine);
    }
  } catch (error) {
    log(`讀取失敗：${error.message}`);
  }
}

async function disconnect() {
  const current = session;
  if (!current) return;
  session = null;
  try {
    // cancel() rejects if the stream already failed; the port still has to be closed.
    await current.reader.cancel().catch((error) => log(`讀取串流已中斷：${error.message}`));
    await current.closed;
    current.reader.releaseLock();
    current.writer.releaseLock();
    await current.port.close();
    log('已中斷連線');
  } catch (error) {
    log(`中斷連線時出錯：${error.message}`);
  }
  render();
}

async function connect() {
  busy = true;
  render();
  try {
    const port = await navigator.serial.requestPort(REQUEST_OPTIONS);
    await port.open({ baudRate: 9600 });
    const reader = port.readable.getReader();
    const writer = port.writable.getWriter();
    session = { port, reader, writer };
    // If the stream ends on its own (module powered off), clean up.
    session.closed = readLoop(reader).then(() => { if (session?.reader === reader) setTimeout(disconnect); });
    const id = port.getInfo().bluetoothServiceClassId;
    log(id ? `已開啟藍牙序列埠 ${id}` : '已開啟序列埠（不是藍牙）');
  } catch (error) {
    log(`連線失敗：${error.name} ${error.message}`);
  }
  busy = false;
  render();
}

async function write(text) {
  await session.writer.write(encoder.encode(text));
}

// Send one ping and wait for the identical line. Returns the round trip in ms, or null.
async function pingOnce(seq, size) {
  const line = buildPing(seq, size);
  let timer;
  const echoed = new Promise((resolve) => {
    waiting = { expected: line, resolve };
    timer = setTimeout(() => resolve(null), TIMEOUT_MS);
  });
  const start = performance.now();
  try {
    await write(line);
    const end = await echoed;
    return end === null ? null : end - start;
  } finally {
    clearTimeout(timer);
    waiting = null;
  }
}

const ms = (value) => (value === null ? '-' : `${value.toFixed(0)} ms`);

async function runPingTest() {
  const size = Number($('size').value);
  busy = true;
  render();
  let rtts = [];
  let sent = 0;
  try {
    await write('\n'); // flush any half line left in the module
    while (sent < PING_COUNT && session) {
      const rtt = await pingOnce(sent, size);
      sent += 1;
      if (rtt !== null) rtts = [...rtts, rtt];
      const s = summarize(rtts, sent);
      $('result').textContent =
        `${size} bytes，已送 ${s.sent}/${PING_COUNT}，收回 ${s.received}，遺失 ${s.lost}\n` +
        `來回時間 最短 ${ms(s.min)}，中位數 ${ms(s.median)}，最長 ${ms(s.max)}`;
      if (sent === 5 && rtts.length === 0) {
        log('前 5 筆都沒有回音，停止。檢查 TXD 是否接到 RXD。');
        break;
      }
    }
    log($('result').textContent);
  } catch (error) {
    log(`測試中斷：${error.message}`);
  }
  busy = false;
  render();
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));

function showStream(st, elapsedMs, done) {
  const s = summarize(st.rtts, st.sent);
  const fps = st.sent / (elapsedMs / 1000);
  $('result').textContent =
    `${st.size} bytes 連續傳送${done ? '（完成）' : '中'}${st.flow ? '，流量控制開' : ''}：目標 ${st.fps} fps，實際 ${fps.toFixed(1)} fps（${((fps * st.size) / 1024).toFixed(1)} KB/s）\n` +
    `送出 ${st.sent}，塞車而跳過 ${st.skipped}，收回 ${s.received}，遺失 ${s.lost}，內容錯誤 ${st.corrupted}\n` +
    `來回時間 最短 ${ms(s.min)}，中位數 ${ms(s.median)}，90% 在 ${ms(s.p90)} 內，最長 ${ms(s.max)}`;
}

// Send a frame every 1/fps s without waiting for echoes, like the game will.
// Drop a frame instead of queueing it when the previous write is still pending, or,
// with flow control on, when MAX_IN_FLIGHT frames are still unanswered. In the game
// the answer will be a 1-byte acknowledgement from the FPGA.
async function runStreamTest() {
  const size = Number($('size').value);
  const fps = Number($('fps').value);
  const flow = $('flow').checked;
  const st = { size, fps, flow, sentAt: new Map(), rtts: [], corrupted: 0, skipped: 0, sent: 0 };
  busy = true;
  render();
  let pending = null;
  let start = 0;
  try {
    await write('\n');
    streaming = st;
    start = performance.now();
    for (let seq = 0; seq < fps * STREAM_SECONDS && session; seq += 1) {
      await sleep(start + (seq * 1000) / fps - performance.now());
      const jammed = flow && countInFlight(st.sentAt.values(), performance.now(), IN_FLIGHT_TIMEOUT) >= MAX_IN_FLIGHT;
      if (pending || jammed) {
        st.skipped += 1;
      } else {
        st.sentAt.set(seq, performance.now());
        st.sent += 1;
        pending = write(buildPing(seq, size)).finally(() => { pending = null; });
      }
      if (seq % 10 === 0) showStream(st, performance.now() - start, false);
    }
    const elapsed = performance.now() - start;
    await pending;
    await sleep(2000); // let late echoes arrive
    showStream(st, elapsed, true);
    log($('result').textContent);
  } catch (error) {
    log(`連續傳送中斷：${error.message}`);
  }
  streaming = null;
  busy = false;
  render();
}

async function sendText(event) {
  event.preventDefault();
  const text = $('text').value;
  if (!session || busy || !text) return;
  try {
    await write(`${text}\n`);
    log(`送出 ${text}`);
  } catch (error) {
    log(`送出失敗：${error.message}`);
  }
}

function showSupport() {
  const chrome = navigator.userAgent.match(/Chrome\/([\d.]+)/);
  const rows = [
    `頁面版本：${PAGE_VERSION}`,
    `安全連線 (HTTPS)：${window.isSecureContext ? '是' : '否'}`,
    `Web Serial：${'serial' in navigator ? '支援' : '不支援'}`,
    `Chrome 版本：${chrome ? chrome[1] : '不是 Chrome'}`,
  ];
  $('support').textContent = rows.join('\n');
}

$('connect').addEventListener('click', connect);
$('disconnect').addEventListener('click', disconnect);
$('ping').addEventListener('click', runPingTest);
$('stream').addEventListener('click', runStreamTest);
$('form').addEventListener('submit', sendText);
showSupport();
render();
