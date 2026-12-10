// Pure image and mask maths. No DOM access, so it runs unchanged in the
// browser and under `node --test`.

export const IMG_SIZE = 256;
export const NUM_CLASSES = 4;

// `name` is the key used in statistics, reports and exports (unchanged from
// the Streamlit app); `label` is how the interface writes it.
export const CLASSES = [
  { id: 0, name: "Background", label: "Background", rgb: [0, 0, 0] },
  { id: 1, name: "Oil Spill", label: "Oil spill", rgb: [255, 0, 124] },
  { id: 2, name: "Look-alike", label: "Look-alike", rgb: [255, 204, 51] },
  { id: 3, name: "Ship/Wake", label: "Ship / wake", rgb: [51, 221, 255] },
];
export const CLASS_NAMES = CLASSES.map((c) => c.name);

const COEF_BITS = 11;
const COEF_SCALE = 1 << COEF_BITS;
const f32 = Math.fround;

// Per-axis taps and fixed-point weights, mirroring OpenCV's
// resize(INTER_LINEAR) for 8-bit images (half-pixel centres, weights rounded
// to 1/2048). OpenCV treats the edges differently per axis: horizontally an
// out-of-range tap collapses to one full-weight sample; vertically the
// fractional weights are kept and the edge row is simply read twice.
function linearTaps(srcLen, dstLen, collapseEdges) {
  const scale = 1 / (dstLen / srcLen);
  const idx = new Int32Array(dstLen);
  const w0 = new Int32Array(dstLen);
  const w1 = new Int32Array(dstLen);
  for (let d = 0; d < dstLen; d++) {
    let f = f32((d + 0.5) * scale - 0.5);
    let s = Math.floor(f);
    f = f32(f - s);
    if (collapseEdges) {
      if (s < 0) { f = 0; s = 0; }
      if (s >= srcLen - 1) { f = 0; s = srcLen - 1; }
    }
    idx[d] = s;
    w0[d] = Math.round(f32(1 - f) * COEF_SCALE);
    w1[d] = Math.round(f * COEF_SCALE);
  }
  return { idx, w0, w1 };
}

// Signed 16x16 multiply keeping the high half, as _mm_mulhi_epi16 does.
const mulhi = (a, b) => (a * b) >> 16;

/**
 * Resize interleaved RGB/RGBA uint8 pixels to dstW x dstH RGB, matching
 * cv2.resize(..., interpolation=cv2.INTER_LINEAR) on x86 builds. OpenCV
 * switches to area averaging for an exact 2x downscale; that is mirrored too.
 */
export function resizeLinearRGB(src, srcW, srcH, channels, dstW, dstH) {
  const out = new Uint8Array(dstW * dstH * 3);

  if (srcW === dstW * 2 && srcH === dstH * 2) {
    for (let y = 0; y < dstH; y++) {
      const r0 = 2 * y * srcW, r1 = r0 + srcW;
      for (let x = 0; x < dstW; x++) {
        const a = (r0 + 2 * x) * channels, b = a + channels;
        const c = (r1 + 2 * x) * channels, d = c + channels;
        const o = (y * dstW + x) * 3;
        for (let k = 0; k < 3; k++) {
          out[o + k] = (src[a + k] + src[b + k] + src[c + k] + src[d + k] + 2) >> 2;
        }
      }
    }
    return out;
  }

  const xs = linearTaps(srcW, dstW, true);
  const ys = linearTaps(srcH, dstH, false);
  const clampRow = (r) => (r < 0 ? 0 : r >= srcH ? srcH - 1 : r);

  // Horizontal pass for each source row that is needed, cached by index.
  const rowCache = new Map();
  const hRow = (sy) => {
    let row = rowCache.get(sy);
    if (row) return row;
    row = new Int32Array(dstW * 3);
    const base = sy * srcW;
    for (let x = 0; x < dstW; x++) {
      const s0 = (base + xs.idx[x]) * channels;
      const s1 = xs.idx[x] + 1 < srcW ? s0 + channels : s0;
      for (let k = 0; k < 3; k++) {
        row[x * 3 + k] = src[s0 + k] * xs.w0[x] + src[s1 + k] * xs.w1[x];
      }
    }
    if (rowCache.size > 4) rowCache.delete(rowCache.keys().next().value);
    rowCache.set(sy, row);
    return row;
  };

  for (let y = 0; y < dstH; y++) {
    const sy = ys.idx[y];
    const r0 = hRow(clampRow(sy));
    const r1 = hRow(clampRow(sy + 1));
    const b0 = ys.w0[y], b1 = ys.w1[y];
    const o = y * dstW * 3;
    for (let i = 0; i < dstW * 3; i++) {
      const v = (mulhi(b0, r0[i] >> 4) + mulhi(b1, r1[i] >> 4) + 2) >> 2;
      out[o + i] = v < 0 ? 0 : v > 255 ? 255 : v;
    }
  }
  return out;
}

/**
 * Shrink RGBA pixels to dstW x dstH by averaging each source block (area
 * resampling). Used for oversized scenes and the display copy; plain array
 * work, so it has no canvas size limit.
 */
export function boxDownsampleRGBA(src, srcW, srcH, dstW, dstH) {
  const out = new Uint8ClampedArray(dstW * dstH * 4);
  const x0 = new Int32Array(dstW + 1);
  for (let x = 0; x <= dstW; x++) x0[x] = Math.min(srcW, Math.round((x * srcW) / dstW));
  const acc = new Float64Array(dstW * 4);
  for (let y = 0; y < dstH; y++) {
    const ya = Math.round((y * srcH) / dstH), yb = Math.max(ya + 1, Math.round(((y + 1) * srcH) / dstH));
    acc.fill(0);
    for (let sy = ya; sy < Math.min(yb, srcH); sy++) {
      const row = sy * srcW * 4;
      for (let x = 0; x < dstW; x++) {
        const xb = Math.max(x0[x] + 1, x0[x + 1]);
        for (let sx = x0[x]; sx < Math.min(xb, srcW); sx++) {
          const i = row + sx * 4;
          acc[x * 4] += src[i]; acc[x * 4 + 1] += src[i + 1]; acc[x * 4 + 2] += src[i + 2]; acc[x * 4 + 3] += src[i + 3];
        }
      }
    }
    const rows = Math.min(yb, srcH) - ya;
    for (let x = 0; x < dstW; x++) {
      const n = rows * (Math.min(Math.max(x0[x] + 1, x0[x + 1]), srcW) - x0[x]);
      const o = (y * dstW + x) * 4;
      for (let k = 0; k < 4; k++) out[o + k] = Math.round(acc[x * 4 + k] / n);
    }
  }
  return out;
}

/**
 * Undo an EXIF orientation (1-8) that a browser applied while decoding, so
 * pixels are back in stored order, as PIL reads them. `data` is the oriented
 * RGBA image of size w x h. Returns { data, width, height } in stored order.
 */
export function unorientRGBA(data, w, h, orientation) {
  if (!(orientation >= 2 && orientation <= 8)) return { data, width: w, height: h };
  const swap = orientation >= 5;
  const W = swap ? h : w, H = swap ? w : h; // stored size
  const out = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      let u, v; // where stored (x, y) landed in the oriented image
      switch (orientation) {
        case 2: u = W - 1 - x; v = y; break;
        case 3: u = W - 1 - x; v = H - 1 - y; break;
        case 4: u = x; v = H - 1 - y; break;
        case 5: u = y; v = x; break;
        case 6: u = H - 1 - y; v = x; break;
        case 7: u = H - 1 - y; v = W - 1 - x; break;
        default: u = y; v = W - 1 - x; break; // 8
      }
      const s = (v * w + u) * 4, d = (y * W + x) * 4;
      out[d] = data[s]; out[d + 1] = data[s + 1]; out[d + 2] = data[s + 2]; out[d + 3] = data[s + 3];
    }
  }
  return { data: out, width: W, height: H };
}

/** RGB uint8 (HWC) -> Float32 NCHW in [0, 1]. */
export function toNCHW(rgb, size = IMG_SIZE) {
  const plane = size * size;
  const data = new Float32Array(3 * plane);
  for (let i = 0; i < plane; i++) {
    data[i] = rgb[i * 3] / 255;
    data[plane + i] = rgb[i * 3 + 1] / 255;
    data[2 * plane + i] = rgb[i * 3 + 2] / 255;
  }
  return data;
}

/** Argmax over the class axis of NCHW logits [1, C, H, W]. Ties go to the lower class, as in torch.argmax. */
export function argmaxMask(logits, size = IMG_SIZE, classes = NUM_CLASSES) {
  const plane = size * size;
  const out = new Uint8Array(plane);
  for (let i = 0; i < plane; i++) {
    let best = 0, bestVal = logits[i];
    for (let c = 1; c < classes; c++) {
      const v = logits[c * plane + i];
      if (v > bestVal) { bestVal = v; best = c; }
    }
    out[i] = best;
  }
  return out;
}

/** Nearest-neighbour resize of a class mask, matching cv2.INTER_NEAREST. */
export function resizeMaskNearest(mask, srcW, srcH, dstW, dstH) {
  if (srcW === dstW && srcH === dstH) return mask;
  const out = new Uint8Array(dstW * dstH);
  const sx = srcW / dstW, sy = srcH / dstH;
  const cols = new Int32Array(dstW);
  for (let x = 0; x < dstW; x++) cols[x] = Math.min(srcW - 1, Math.floor(x * sx));
  for (let y = 0; y < dstH; y++) {
    const row = Math.min(srcH - 1, Math.floor(y * sy)) * srcW;
    for (let x = 0; x < dstW; x++) out[y * dstW + x] = mask[row + cols[x]];
  }
  return out;
}

/** Per-class pixel counts and percentages, keyed by class name. */
export function computeStatistics(mask) {
  const counts = new Array(NUM_CLASSES).fill(0);
  for (let i = 0; i < mask.length; i++) counts[mask[i]]++;
  const stats = {};
  CLASSES.forEach((c) => {
    stats[c.name] = { count: counts[c.id], percentage: (counts[c.id] / mask.length) * 100 };
  });
  return stats;
}

/** Class mask -> RGBA pixels in the class colours. */
export function maskToRGBA(mask) {
  const out = new Uint8ClampedArray(mask.length * 4);
  for (let i = 0; i < mask.length; i++) {
    const c = CLASSES[mask[i]].rgb;
    const j = i * 4;
    out[j] = c[0]; out[j + 1] = c[1]; out[j + 2] = c[2]; out[j + 3] = 255;
  }
  return out;
}

/**
 * Alpha-blend enabled, non-background classes over the image and optionally
 * outline each region in white. `rgba` is the source pixels (RGBA).
 */
export function blendOverlay(rgba, mask, w, h, { alpha, enabled, contours }) {
  const out = new Uint8ClampedArray(rgba);
  const on = new Array(NUM_CLASSES).fill(false);
  enabled.forEach((c) => { if (c !== 0) on[c] = true; });
  if (!on.some(Boolean)) return out;

  for (let i = 0; i < w * h; i++) {
    const cls = mask[i];
    if (!on[cls]) continue;
    const c = CLASSES[cls].rgb, j = i * 4;
    // Truncate like numpy's astype(np.uint8) in the original overlay.
    out[j] = Math.floor(alpha * c[0] + (1 - alpha) * rgba[j]);
    out[j + 1] = Math.floor(alpha * c[1] + (1 - alpha) * rgba[j + 1]);
    out[j + 2] = Math.floor(alpha * c[2] + (1 - alpha) * rgba[j + 2]);
  }

  if (contours) {
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x, cls = mask[i];
        if (!on[cls]) continue;
        const edge =
          x === 0 || y === 0 || x === w - 1 || y === h - 1 ||
          mask[i - 1] !== cls || mask[i + 1] !== cls || mask[i - w] !== cls || mask[i + w] !== cls;
        if (edge) { const j = i * 4; out[j] = 255; out[j + 1] = 255; out[j + 2] = 255; }
      }
    }
  }
  return out;
}
