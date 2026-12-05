// Pure logic for the jump detector: image to silhouette, silhouette to centroid,
// centroid sequence to jump events. No browser APIs, so Node can test it.

export const WIDTH = 40;
export const HEIGHT = 60;

export const DEFAULT_CONFIG = Object.freeze({
  minPixels: 40,     // fewer silhouette pixels than this: nobody in view
  calibFrames: 15,   // standing frames averaged before detection starts (about 0.5 s)
  riseRatio: 0.06,   // centroid rise, as a fraction of body height, that counts as a jump
  returnRatio: 0.03, // must come back below this before the next jump can fire
  confirmFrames: 2,  // consecutive frames above riseRatio
  maxAirFrames: 45,  // up longer than this means the person moved: recalibrate
  alpha: 0.05,       // how fast the standing baseline follows slow drift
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

// First row where the cumulative pixel count passes `fraction` of the total.
function rowAt(rows, count, fraction) {
  const target = fraction * count;
  let acc = 0;
  for (let y = 0; y < rows.length; y += 1) {
    acc += rows[y];
    if (acc > target) return y;
  }
  return rows.length - 1;
}

export function measure(mask, w, h) {
  if (mask.length !== w * h) throw new RangeError('mask size does not match w x h');
  const rows = new Uint32Array(h);
  let count = 0;
  let sumY = 0;
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      if (mask[y * w + x]) {
        rows[y] += 1;
        count += 1;
        sumY += y;
      }
    }
  }
  if (count === 0) return { count: 0, cy: null, top: null, bottom: null, height: 0 };
  // 2nd and 98th percentile rows, so a few noise pixels do not stretch the body
  const top = rowAt(rows, count, 0.02);
  const bottom = rowAt(rows, count, 0.98);
  return { count, cy: sumY / count, top, bottom, height: bottom - top + 1 };
}

export function initialState() {
  return Object.freeze({
    phase: 'NO_PERSON', baseY: null, baseH: null, frames: 0, above: 0, air: 0, jumps: 0,
  });
}

const result = (state, rise, event) => ({ state: Object.freeze(state), rise, event });

// One frame of the detector. Row numbers grow downward, so a jump makes cy smaller.
//   NO_PERSON -> CALIBRATING -> STANDING <-> AIRBORNE
export function step(state, m, config = DEFAULT_CONFIG) {
  const c = config;
  if (m.count < c.minPixels || !(m.height > 0)) {
    return result({ ...initialState(), jumps: state.jumps }, null, null);
  }
  if (state.phase === 'NO_PERSON') {
    return result({ ...state, phase: 'CALIBRATING', baseY: m.cy, baseH: m.height, frames: 1, above: 0, air: 0 }, 0, null);
  }

  const rise = (state.baseY - m.cy) / state.baseH;

  if (state.phase === 'CALIBRATING') {
    const n = state.frames + 1;
    return result({
      ...state,
      phase: n >= c.calibFrames ? 'STANDING' : 'CALIBRATING',
      baseY: state.baseY + (m.cy - state.baseY) / n,
      baseH: state.baseH + (m.height - state.baseH) / n,
      frames: n,
    }, rise, null);
  }

  if (state.phase === 'STANDING') {
    if (rise > c.riseRatio) {
      const above = state.above + 1;
      if (above >= c.confirmFrames) {
        return result({ ...state, phase: 'AIRBORNE', above: 0, air: 0, jumps: state.jumps + 1 }, rise, 'jump');
      }
      return result({ ...state, above }, rise, null);
    }
    return result({
      ...state,
      above: 0,
      baseY: state.baseY + c.alpha * (m.cy - state.baseY),
      baseH: state.baseH + c.alpha * (m.height - state.baseH),
    }, rise, null);
  }

  // AIRBORNE
  if (rise < c.returnRatio) return result({ ...state, phase: 'STANDING', air: 0 }, rise, null);
  const air = state.air + 1;
  if (air > c.maxAirFrames) {
    return result({ ...state, phase: 'CALIBRATING', baseY: m.cy, baseH: m.height, frames: 1, air: 0 }, rise, null);
  }
  return result({ ...state, air }, rise, null);
}
