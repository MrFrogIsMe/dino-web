// Pure logic for the jump detector: image to silhouette, row spans to head row,
// head rows to jump events. No browser APIs, so Node can test it.

export const WIDTH = 40;
export const HEIGHT = 60;

// Same numbers as the FPGA (final/rtl/jump/jump_detect.v). marginRows is 3 + SW4..SW2 - 2 x SW5 there.
export const DEFAULT_CONFIG = Object.freeze({
  minPixels: 40,      // fewer silhouette cells than this: nobody in view
  calibFrames: 16,    // standing frames averaged before detection starts (about 0.5 s)
  marginRows: 3,      // head rise in rows that counts as a jump; landing is below half of it
  cooldownFrames: 6,  // after landing, ignore this many frames (knee bounce)
  maxAirFrames: 45,   // up longer than this (arms held up, person moved): recalibrate
  alpha: 1 / 16,      // how fast the standing head row follows slow drift
});

export function toGray(rgba, w, h) {
  const out = new Uint8Array(w * h);
  for (let i = 0, j = 0; i < out.length; i += 1, j += 4) {
    out[i] = (rgba[j] * 77 + rgba[j + 1] * 150 + rgba[j + 2] * 29) >> 8;
  }
  return out;
}

export function averageFrames(frames) {
  if (frames.length === 0) throw new RangeError('no frames to average');
  const n = frames[0].length;
  const sum = new Float64Array(n);
  for (const frame of frames) {
    if (frame.length !== n) throw new RangeError('frames differ in size');
    for (let i = 0; i < n; i += 1) sum[i] += frame[i];
  }
  return Uint8Array.from(sum, (v) => Math.round(v / frames.length));
}

// Median of (frame - background). Cancels auto-exposure shifts as long as
// the person covers less than half the frame.
function medianShift(gray, background) {
  const hist = new Uint32Array(511);
  for (let i = 0; i < gray.length; i += 1) hist[gray[i] - background[i] + 255] += 1;
  let acc = 0;
  for (let d = 0; d < hist.length; d += 1) {
    acc += hist[d];
    if (acc * 2 >= gray.length) return d - 255;
  }
  return 0;
}

export function silhouette(gray, background, threshold) {
  if (gray.length !== background.length) throw new RangeError('frame and background differ in size');
  const shift = medianShift(gray, background);
  return Uint8Array.from(gray, (g, i) => (Math.abs(g - background[i] - shift) > threshold ? 1 : 0));
}

// What the FPGA measures from one frame of row spans (frame-core rowSpans, 0x3F = empty row):
//   count  silhouette cells, right - left + 1 per row
//   head   first row where this row and the next both have a span, so one noise row
//          above the head is skipped; null when no two rows in a row exist
export function measureSpans(spans) {
  const h = spans.length / 2;
  const filled = (y) => spans[y * 2] <= 39 && spans[y * 2 + 1] <= 39 && spans[y * 2] <= spans[y * 2 + 1];
  let count = 0;
  let head = null;
  for (let y = 0; y < h; y += 1) {
    if (!filled(y)) continue;
    count += spans[y * 2 + 1] - spans[y * 2] + 1;
    if (head === null && y + 1 < h && filled(y + 1)) head = y;
  }
  return { count, head };
}

export function initialState() {
  return Object.freeze({
    phase: 'NO_PERSON', baseY: null, calibSum: 0, frames: 0, air: 0, cool: 0, jumps: 0,
  });
}

const result = (state, rise, event) => ({ state: Object.freeze(state), rise, event });

// One frame of the detector, same rules as the FPGA's jump_detect (head version).
// Row numbers grow downward, so a jump makes the head row smaller; rise is in rows.
//   NO_PERSON -> CALIBRATING -> STANDING <-> AIRBORNE
export function step(state, m, config = DEFAULT_CONFIG) {
  const c = config;
  if (m.count < c.minPixels || m.head === null) {
    return result({ ...initialState(), jumps: state.jumps }, null, null);
  }
  if (state.phase === 'NO_PERSON') {
    return result({ ...initialState(), jumps: state.jumps, phase: 'CALIBRATING', calibSum: m.head, frames: 1 }, null, null);
  }
  if (state.phase === 'CALIBRATING') {
    const n = state.frames + 1;
    const calibSum = state.calibSum + m.head;
    const done = n >= c.calibFrames;
    return result({
      ...state,
      phase: done ? 'STANDING' : 'CALIBRATING',
      baseY: done ? calibSum / n : null,
      calibSum,
      frames: n,
      cool: 0,
    }, null, null);
  }

  const rise = state.baseY - m.head;

  if (state.phase === 'STANDING') {
    if (state.cool > 0) return result({ ...state, cool: state.cool - 1 }, rise, null);
    if (rise >= c.marginRows) {
      return result({ ...state, phase: 'AIRBORNE', air: 0, jumps: state.jumps + 1 }, rise, 'jump');
    }
    return result({ ...state, baseY: state.baseY + c.alpha * (m.head - state.baseY) }, rise, null);
  }

  // AIRBORNE
  if (rise < c.marginRows / 2) return result({ ...state, phase: 'STANDING', air: 0, cool: c.cooldownFrames }, rise, null);
  const air = state.air + 1;
  if (air > c.maxAirFrames) {
    return result({ ...state, phase: 'CALIBRATING', baseY: null, calibSum: m.head, frames: 1, air: 0 }, rise, null);
  }
  return result({ ...state, air }, rise, null);
}
