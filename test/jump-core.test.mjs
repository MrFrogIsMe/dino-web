import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_CONFIG, averageFrames, initialState, measure, silhouette, step, toGray,
} from '../jump-core.mjs';

test('toGray weights RGB like luma and ignores alpha', () => {
  const rgba = Uint8Array.from([255, 255, 255, 0, 0, 0, 0, 255, 255, 0, 0, 255, 0, 255, 0, 255]);
  assert.deepEqual([...toGray(rgba, 4, 1)], [255, 0, 76, 149]);
});

test('averageFrames averages per pixel and rounds', () => {
  assert.deepEqual([...averageFrames([Uint8Array.from([0, 10, 1]), Uint8Array.from([10, 20, 2])])], [5, 15, 2]);
});

test('averageFrames rejects empty or mismatched input', () => {
  assert.throws(() => averageFrames([]), RangeError);
  assert.throws(() => averageFrames([new Uint8Array(2), new Uint8Array(3)]), RangeError);
});

test('silhouette marks pixels that differ from the background', () => {
  const bg = new Uint8Array(10).fill(100);
  const gray = Uint8Array.from(bg);
  gray[3] = 20;
  gray[4] = 180;
  assert.deepEqual([...silhouette(gray, bg, 30)], [0, 0, 0, 1, 1, 0, 0, 0, 0, 0]);
});

test('silhouette ignores a global brightness change (auto exposure)', () => {
  const bg = new Uint8Array(10).fill(100);
  const gray = new Uint8Array(10).fill(140);
  gray[7] = 20;
  assert.deepEqual([...silhouette(gray, bg, 30)], [0, 0, 0, 0, 0, 0, 0, 1, 0, 0]);
});

test('silhouette rejects frames of different size', () => {
  assert.throws(() => silhouette(new Uint8Array(4), new Uint8Array(5), 30), RangeError);
});

function block(w, h, top, bottom, left, right) {
  const mask = new Uint8Array(w * h);
  for (let y = top; y <= bottom; y += 1) {
    for (let x = left; x <= right; x += 1) mask[y * w + x] = 1;
  }
  return mask;
}

test('measure gives centroid row and body height', () => {
  const m = measure(block(20, 60, 10, 49, 5, 14), 20, 60);
  assert.deepEqual(m, { count: 400, cy: 29.5, top: 10, bottom: 49, height: 40 });
});

test('measure height ignores a stray noise pixel', () => {
  const mask = block(20, 60, 10, 49, 5, 14);
  mask[0] = 1;
  const m = measure(mask, 20, 60);
  assert.equal(m.top, 10);
  assert.equal(m.height, 40);
});

test('measure of an empty mask has no centroid', () => {
  assert.deepEqual(measure(new Uint8Array(12), 3, 4), { count: 0, cy: null, top: null, bottom: null, height: 0 });
});

// ---- detector ----

const stand = { count: 500, cy: 30, height: 50 };
const at = (cy) => ({ ...stand, cy });
const nobody = { count: 0, cy: null, height: 0 };

function run(state, frames) {
  let s = state;
  const events = [];
  for (const m of frames) {
    const r = step(s, m);
    events.push(r.event);
    s = r.state;
  }
  return { state: s, events };
}

const repeat = (m, n) => Array.from({ length: n }, () => m);
const standing = () => run(initialState(), repeat(stand, DEFAULT_CONFIG.calibFrames)).state;

test('detector calibrates before it reports anything', () => {
  const { state, events } = run(initialState(), repeat(stand, DEFAULT_CONFIG.calibFrames));
  assert.equal(state.phase, 'STANDING');
  assert.equal(state.baseY, 30);
  assert.equal(state.baseH, 50);
  assert.ok(events.every((e) => e === null));
});

test('a jump fires once on the second frame above the threshold', () => {
  // rise 4 rows / 50 = 0.08 > 0.06
  const { state, events } = run(standing(), [at(26), at(26), at(24), at(24), at(24)]);
  assert.deepEqual(events, [null, 'jump', null, null, null]);
  assert.equal(state.phase, 'AIRBORNE');
  assert.equal(state.jumps, 1);
});

test('a one-frame spike is not a jump', () => {
  const { state, events } = run(standing(), [at(26), at(30), at(26), at(30)]);
  assert.ok(events.every((e) => e === null));
  assert.equal(state.jumps, 0);
});

test('the next jump needs a return to standing first', () => {
  // 0.05 is below the jump threshold but above the return threshold: still airborne
  const air = run(standing(), [at(26), at(26), at(27.5), at(26), at(26)]);
  assert.equal(air.state.jumps, 1);
  const again = run(air.state, [at(30), at(26), at(26)]);
  assert.deepEqual(again.events, [null, null, 'jump']);
  assert.equal(again.state.jumps, 2);
});

test('staying up too long means the person moved: recalibrate', () => {
  const air = run(standing(), [at(26), at(26)]).state;
  const { state } = run(air, repeat(at(20), DEFAULT_CONFIG.maxAirFrames + 1));
  assert.equal(state.phase, 'CALIBRATING');
  assert.equal(state.jumps, 1);
});

test('the baseline follows slow drift without firing', () => {
  const { state, events } = run(standing(), repeat(at(29), 100));
  assert.ok(events.every((e) => e === null));
  assert.ok(Math.abs(state.baseY - 29) < 0.01);
});

test('leaving the view resets the baseline but keeps the jump count', () => {
  const air = run(standing(), [at(26), at(26)]).state;
  const r = step(air, nobody);
  assert.equal(r.state.phase, 'NO_PERSON');
  assert.equal(r.state.baseY, null);
  assert.equal(r.state.jumps, 1);
  assert.equal(r.rise, null);
});

test('step never modifies the state it is given', () => {
  const s = standing();
  assert.ok(Object.isFrozen(s));
  step(s, at(26));
  assert.equal(s.above, 0);
});

test('step accepts a custom threshold', () => {
  const cfg = { ...DEFAULT_CONFIG, riseRatio: 0.1 };
  let s = standing();
  const events = [];
  for (const m of [at(26), at(26), at(30), at(24), at(24)]) {
    const r = step(s, m, cfg);
    events.push(r.event);
    s = r.state;
  }
  // 0.08 is under 0.1; 0.12 is over
  assert.deepEqual(events, [null, null, null, null, 'jump']);
});
