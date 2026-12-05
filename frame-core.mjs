// Silhouette frame format sent to the DE10-Lite (see final/docs/design.md section 9).
//   byte 0       START (0xFE)
//   bytes 1..120 row 0..59: left edge, right edge (0..39), EMPTY (0x3F) twice for an empty row
//   byte 121     XOR of bytes 1..120
// The FPGA answers each frame with ACK (good) or NAK (bad). It sends CAPTURE then CAPTURE_CHECK
// when KEY1's 3-second countdown on the big screen ends: the page then takes the background at once.
// Both bytes must arrive back to back; a lone 0x42 from line noise kept retaking the background.

export const START = 0xfe;
export const EMPTY = 0x3f;
export const ACK = 0x06;
export const NAK = 0x15;
export const CAPTURE = 0x42;
export const CAPTURE_CHECK = 0xbd; // CAPTURE inverted
export const FRAME_BYTES = 122;

// Left and right edge of the silhouette in each row. A pixel with no left or right
// neighbour is treated as noise. `mirror` flips the image left to right.
export function rowSpans(mask, w, h, mirror) {
  if (mask.length !== w * h) throw new RangeError('mask size does not match w x h');
  const spans = new Uint8Array(h * 2).fill(EMPTY);
  for (let y = 0; y < h; y += 1) {
    const row = y * w;
    const solid = (x) => mask[row + x] && ((x > 0 && mask[row + x - 1]) || (x < w - 1 && mask[row + x + 1]));
    let left = -1;
    let right = -1;
    for (let x = 0; x < w; x += 1) {
      if (solid(x)) {
        if (left < 0) left = x;
        right = x;
      }
    }
    if (left >= 0) {
      spans[y * 2] = mirror ? w - 1 - right : left;
      spans[y * 2 + 1] = mirror ? w - 1 - left : right;
    }
  }
  return spans;
}

export function encodeFrame(spans) {
  if (spans.length !== FRAME_BYTES - 2) throw new RangeError(`need ${FRAME_BYTES - 2} span bytes`);
  const frame = new Uint8Array(FRAME_BYTES);
  frame[0] = START;
  let check = 0;
  spans.forEach((v, i) => {
    if (v !== EMPTY && v > 39) throw new RangeError(`span byte ${i} is ${v}, must be 0..39 or 0x3F`);
    frame[i + 1] = v;
    check ^= v;
  });
  frame[FRAME_BYTES - 1] = check;
  return frame;
}

// Sort the bytes the FPGA sent back. `prev` is the last byte of the previous chunk, so a
// CAPTURE pair split across two reads still counts. Anything else is counted as noise.
export function parseAnswers(bytes, prev = null) {
  const out = { acks: 0, naks: 0, captures: 0, noise: 0, prev };
  let last = prev;
  for (const b of bytes) {
    if (b === ACK) out.acks += 1;
    else if (b === NAK) out.naks += 1;
    else if (b === CAPTURE_CHECK && last === CAPTURE) out.captures += 1;
    else if (b !== CAPTURE) out.noise += 1;
    if (last === CAPTURE && b !== CAPTURE_CHECK) out.noise += 1; // CAPTURE without its check byte
    last = b;
  }
  return { ...out, prev: last };
}
