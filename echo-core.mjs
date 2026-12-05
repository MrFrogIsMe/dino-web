// Pure logic for the echo test page. No browser APIs, so Node can test it.

// Standard SPP UUID, the service an HC-05 exposes.
export const REQUEST_OPTIONS = Object.freeze({
  allowedBluetoothServiceClassIds: ['00001101-0000-1000-8000-00805f9b34fb'],
});

const FILLER = 'abcdefghijklmnopqrstuvwxyz0123456789';

// One ping is a line of exactly `size` ASCII bytes: "#<seq>:<filler>\n".
export function buildPing(seq, size) {
  const head = `#${seq}:`;
  const fill = size - head.length - 1;
  if (fill < 0) throw new RangeError(`size ${size} is too small for ${head}`);
  return `${head}${FILLER.repeat(Math.ceil(fill / FILLER.length)).slice(0, fill)}\n`;
}

// Cut `buffer + chunk` into complete lines (newline kept) and an unfinished tail.
export function splitLines(buffer, chunk) {
  const parts = (buffer + chunk).split('\n');
  return { lines: parts.slice(0, -1).map((line) => `${line}\n`), rest: parts.at(-1) };
}

export function summarize(rtts, sent) {
  const sorted = [...rtts].sort((a, b) => a - b);
  const n = sorted.length;
  const mid = Math.floor(n / 2);
  const median = n % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  return {
    sent,
    received: n,
    lost: sent - n,
    min: n ? sorted[0] : null,
    median: n ? median : null,
    p90: n ? sorted[Math.ceil(0.9 * n) - 1] : null,
    max: n ? sorted[n - 1] : null,
  };
}

// Sequence number of an echoed line, or null if it is not exactly a ping of this size.
export function parseEcho(line, size) {
  const match = /^#(\d+):/.exec(line);
  if (!match) return null;
  const seq = Number(match[1]);
  return line === buildPing(seq, size) ? seq : null;
}

// Frames sent but not echoed yet, ignoring ones older than timeoutMs (treated as lost).
export function countInFlight(sentTimes, now, timeoutMs) {
  return [...sentTimes].filter((t) => now - t < timeoutMs).length;
}
