import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_CONFIG, averageFrames, initialState, measureSpans, silhouette, step, toGray,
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

// Row spans as rowSpans gives them: [left, right] per row, 0x3F twice for an empty row.
function spansOf(rows, h = 60) {
  const spans = new Uint8Array(h * 2).fill(0x3f);
  for (const [y, l, r] of rows) {
    spans[y * 2] = l;
    spans[y * 2 + 1] = r;
  }
  return spans;
}
const body = (top, bottom) => Array.from({ length: bottom - top + 1 }, (_, i) => [top + i, 15, 24]);

test('measureSpans counts cells and finds the head row', () => {
  assert.deepEqual(measureSpans(spansOf(body(10, 49))), { count: 400, head: 10 });
});

test('measureSpans skips a single noise row above the head', () => {
  const m = measureSpans(spansOf([[3, 20, 21], ...body(10, 49)]));
  assert.equal(m.head, 10);
  assert.equal(m.count, 402);
});

test('measureSpans has no head without two filled rows in a row', () => {
  assert.deepEqual(measureSpans(spansOf([[5, 1, 2], [7, 1, 2]])), { count: 4, head: null });
  assert.deepEqual(measureSpans(spansOf([])), { count: 0, head: null });
});

test('measureSpans ignores invalid spans like the FPGA', () => {
  assert.deepEqual(measureSpans(spansOf([[20, 30, 10], [21, 5, 45]])), { count: 0, head: null });
});

// ---- detector: same scenarios as final/tb/tb_jump_detect.v ----

const at = (head) => ({ count: 400, head });
const nobody = { count: 0, head: null };

function run(state, frames, config = DEFAULT_CONFIG) {
  let s = state;
  const events = [];
  for (const m of frames) {
    const r = step(s, m, config);
    events.push(r.event);
    s = r.state;
  }
  return { state: s, events };
}

const repeat = (m, n) => Array.from({ length: n }, () => m);
const standing = (config = DEFAULT_CONFIG) => run(initialState(), repeat(at(10), config.calibFrames), config).state;

test('detector calibrates before it reports anything', () => {
  const { state, events } = run(initialState(), repeat(at(10), DEFAULT_CONFIG.calibFrames));
  assert.equal(state.phase, 'STANDING');
  assert.equal(state.baseY, 10);
  assert.ok(events.every((e) => e === null));
});

test('2 rows up is not a jump, 3 rows fires on the first frame', () => {
  assert.deepEqual(run(standing(), [at(8)]).events, [null]);
  const { state, events } = run(standing(), [at(7), at(2), at(2), at(2)]);
  assert.deepEqual(events, ['jump', null, null, null]);
  assert.equal(state.phase, 'AIRBORNE');
  assert.equal(state.jumps, 1);
});

test('a 2-row flicker of the head is ignored', () => {
  const { state, events } = run(standing(), [at(8), at(10), at(8), at(11), at(8), at(10)]);
  assert.ok(events.every((e) => e === null));
  assert.equal(state.jumps, 0);
});

test('hovering above the landing line stays airborne', () => {
  const { state, events } = run(standing(), [at(7), ...repeat(at(8), 5), at(6)]);
  assert.equal(events.filter(Boolean).length, 1);
  assert.equal(state.phase, 'AIRBORNE');
});

test('a bounce right after landing is ignored, then jumps work again', () => {
  const air = run(standing(), [at(7)]).state;
  const landed = run(air, [at(10)]).state;
  assert.equal(landed.phase, 'STANDING');
  const bounce = run(landed, repeat(at(6), 2));
  assert.ok(bounce.events.every((e) => e === null));
  const again = run(bounce.state, [...repeat(at(10), 4), at(6)]);
  assert.deepEqual(again.events, [null, null, null, null, 'jump']);
  assert.equal(again.state.jumps, 2);
});

test('staying up too long recalibrates and keeps the count', () => {
  const air = run(standing(), [at(6)]).state;
  const { state } = run(air, repeat(at(2), DEFAULT_CONFIG.maxAirFrames + 1));
  assert.equal(state.phase, 'CALIBRATING');
  assert.equal(state.jumps, 1);
});

test('the baseline follows a slow walk forward without firing', () => {
  const { state, events } = run(standing(), [...repeat(at(9), 40), ...repeat(at(8), 40), ...repeat(at(7), 40)]);
  assert.ok(events.every((e) => e === null));
  assert.ok(Math.abs(state.baseY - 7) < 0.15);
  assert.deepEqual(run(state, [at(4)]).events, ['jump']);
});

test('a bigger margin needs a bigger rise', () => {
  const cfg = { ...DEFAULT_CONFIG, marginRows: 5 };
  assert.deepEqual(run(standing(cfg), [at(6)], cfg).events, [null]);
  assert.deepEqual(run(standing(cfg), [at(5)], cfg).events, ['jump']);
});

test('leaving the view or noise only resets the baseline but keeps the count', () => {
  const air = run(standing(), [at(6)]).state;
  for (const m of [nobody, { count: 400, head: null }, { count: 10, head: 10 }]) {
    const r = step(air, m);
    assert.equal(r.state.phase, 'NO_PERSON');
    assert.equal(r.state.baseY, null);
    assert.equal(r.state.jumps, 1);
    assert.equal(r.rise, null);
  }
});

test('step never modifies the state it is given', () => {
  const s = standing();
  assert.ok(Object.isFrozen(s));
  step(s, at(6));
  assert.equal(s.phase, 'STANDING');
});
