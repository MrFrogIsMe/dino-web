import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ACK, CAPTURE, CAPTURE_CHECK, EMPTY, FRAME_BYTES, NAK, START, encodeFrame, parseAnswers, rowSpans,
} from '../frame-core.mjs';

const W = 40;
const H = 60;

function maskWith(cells) {
  const mask = new Uint8Array(W * H);
  for (const [x, y] of cells) mask[y * W + x] = 1;
  return mask;
}

function rect(top, bottom, left, right) {
  const cells = [];
  for (let y = top; y <= bottom; y += 1) for (let x = left; x <= right; x += 1) cells.push([x, y]);
  return cells;
}

test('protocol constants match docs/design.md section 9', () => {
  assert.equal(START, 0xfe);
  assert.equal(EMPTY, 0x3f);
  assert.equal(ACK, 0x06);
  assert.equal(NAK, 0x15);
  assert.equal(FRAME_BYTES, 122);
});

test('rowSpans gives left and right edge per row, empty rows as 0x3F', () => {
  const spans = rowSpans(maskWith(rect(10, 49, 15, 24)), W, H, false);
  assert.equal(spans.length, 120);
  assert.deepEqual([spans[20], spans[21]], [15, 24]);
  assert.deepEqual([spans[0], spans[1]], [EMPTY, EMPTY]);
  assert.deepEqual([spans[98], spans[99]], [15, 24]);
  assert.deepEqual([spans[100], spans[101]], [EMPTY, EMPTY]);
});

test('rowSpans ignores a pixel with no left or right neighbour', () => {
  const spans = rowSpans(maskWith([[0, 5], ...rect(5, 5, 15, 24), [30, 6]]), W, H, false);
  assert.deepEqual([spans[10], spans[11]], [15, 24]);
  assert.deepEqual([spans[12], spans[13]], [EMPTY, EMPTY]);
});

test('rowSpans fills the gap between arm and body', () => {
  const spans = rowSpans(maskWith([...rect(3, 3, 2, 4), ...rect(3, 3, 20, 25)]), W, H, false);
  assert.deepEqual([spans[6], spans[7]], [2, 25]);
});

test('rowSpans mirror flips left and right', () => {
  const spans = rowSpans(maskWith(rect(0, 0, 0, 9)), W, H, true);
  assert.deepEqual([spans[0], spans[1]], [30, 39]);
});

test('rowSpans rejects a mask of the wrong size', () => {
  assert.throws(() => rowSpans(new Uint8Array(10), W, H, false), RangeError);
});

test('encodeFrame adds start byte and XOR checksum', () => {
  const spans = new Uint8Array(120).fill(EMPTY);
  spans[0] = 1;
  spans[1] = 2;
  const frame = encodeFrame(spans);
  assert.equal(frame.length, FRAME_BYTES);
  assert.equal(frame[0], START);
  assert.deepEqual([frame[1], frame[2], frame[3]], [1, 2, EMPTY]);
  assert.equal(frame[121], 1 ^ 2); // the 118 EMPTY bytes cancel out in pairs
});

test('encodeFrame keeps every data byte below 0x40', () => {
  const frame = encodeFrame(rowSpans(maskWith(rect(0, 59, 0, 39)), W, H, false));
  assert.ok(frame.slice(1).every((b) => b < 0x40));
});

test('encodeFrame rejects bad spans', () => {
  assert.throws(() => encodeFrame(new Uint8Array(119)), RangeError);
  const bad = new Uint8Array(120).fill(EMPTY);
  bad[5] = 40;
  assert.throws(() => encodeFrame(bad), RangeError);
});

test('CAPTURE byte differs from ACK, NAK, START and every span value', () => {
  assert.ok(![ACK, NAK, START].includes(CAPTURE));
  assert.ok(CAPTURE > 39 && CAPTURE !== EMPTY);
});

test('parseAnswers counts ACK and NAK', () => {
  const r = parseAnswers([ACK, ACK, NAK]);
  assert.deepEqual([r.acks, r.naks, r.captures, r.noise], [2, 1, 0, 0]);
});

test('a lone CAPTURE byte does not take the background', () => {
  const r = parseAnswers([ACK, CAPTURE, ACK, 0x13]);
  assert.equal(r.captures, 0);
  assert.equal(r.noise, 2); // CAPTURE without its check byte, and 0x13
  assert.equal(r.acks, 2);
});

test('CAPTURE followed by CAPTURE_CHECK takes the background once', () => {
  const r = parseAnswers([ACK, CAPTURE, CAPTURE_CHECK, ACK]);
  assert.deepEqual([r.acks, r.captures, r.noise], [2, 1, 0]);
});

test('a CAPTURE pair split across two reads still counts', () => {
  const a = parseAnswers([ACK, CAPTURE]);
  assert.equal(a.captures, 0);
  const b = parseAnswers([CAPTURE_CHECK], a.prev);
  assert.equal(b.captures, 1);
  assert.equal(a.noise + b.noise, 0);
});

test('a CHECK byte alone is noise', () => {
  assert.deepEqual([parseAnswers([CAPTURE_CHECK]).captures, parseAnswers([CAPTURE_CHECK]).noise], [0, 1]);
});
