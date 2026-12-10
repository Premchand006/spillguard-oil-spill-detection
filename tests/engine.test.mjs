import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import {
  resizeLinearRGB, toNCHW, argmaxMask, resizeMaskNearest,
  computeStatistics, maskToRGBA, blendOverlay, boxDownsampleRGBA, unorientRGBA,
} from "../public/js/engine.js";

const fixture = (name) => new Uint8Array(readFileSync(fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url))));

// Same formula as synthetic() in tools/make_fixtures.py, emitted as RGBA.
function synthetic(w, h) {
  const out = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      for (let c = 0; c < 3; c++) {
        const v = (BigInt(x) * 73856093n) ^ (BigInt(y) * 19349663n) ^ BigInt(c * 83492791);
        const noise = Number((v & 0xffffffffn) % 97n);
        const base = (x + y * 2 + c * 40) % 256;
        out[(y * w + x) * 4 + c] = (base + noise) % 256;
      }
      out[(y * w + x) * 4 + 3] = 255;
    }
  }
  return out;
}

for (const [w, h] of [[700, 500], [512, 512], [100, 80], [1000, 1000], [257, 255], [300, 1200]]) {
  test(`resizeLinearRGB matches cv2.INTER_LINEAR for ${w}x${h} -> 256x256`, () => {
    const got = resizeLinearRGB(synthetic(w, h), w, h, 4, 256, 256);
    const want = fixture(`resize_${w}x${h}.bin`);
    let mismatched = 0, maxDiff = 0;
    for (let i = 0; i < want.length; i++) {
      const d = Math.abs(got[i] - want[i]);
      if (d) { mismatched++; maxDiff = Math.max(maxDiff, d); }
    }
    assert.equal(mismatched, 0, `${mismatched} of ${want.length} values differ (max ${maxDiff})`);
  });
}

test("toNCHW splits channels into planes scaled to [0, 1]", () => {
  const rgb = new Uint8Array([255, 0, 51, 0, 255, 102, 0, 0, 255, 255, 255, 255]);
  const t = toNCHW(rgb, 2);
  assert.deepEqual(Array.from(t.slice(0, 4)), [1, 0, 0, 1]);
  assert.deepEqual(Array.from(t.slice(4, 8)), [0, 1, 0, 1]);
  assert.ok(Math.abs(t[8] - 0.2) < 1e-6);
});

test("argmaxMask picks the highest logit and breaks ties toward the lower class", () => {
  // 2x2 image, 4 classes, NCHW
  const logits = new Float32Array([
    1, 0, 0, 5, // class 0
    0, 3, 0, 5, // class 1
    0, 2, 4, 1, // class 2
    0, 1, 0, 0, // class 3
  ]);
  assert.deepEqual(Array.from(argmaxMask(logits, 2)), [0, 1, 2, 0]);
});

test("resizeMaskNearest matches cv2.INTER_NEAREST index mapping", () => {
  const mask = new Uint8Array([0, 1, 2, 3]); // 2x2
  assert.deepEqual(Array.from(resizeMaskNearest(mask, 2, 2, 4, 2)), [0, 0, 1, 1, 2, 2, 3, 3]);
  assert.equal(resizeMaskNearest(mask, 2, 2, 2, 2), mask);
});

test("computeStatistics reports counts and percentages per class", () => {
  const s = computeStatistics(new Uint8Array([0, 0, 1, 3]));
  assert.deepEqual(s["Background"], { count: 2, percentage: 50 });
  assert.deepEqual(s["Oil Spill"], { count: 1, percentage: 25 });
  assert.deepEqual(s["Look-alike"], { count: 0, percentage: 0 });
  assert.deepEqual(s["Ship/Wake"], { count: 1, percentage: 25 });
});

test("maskToRGBA uses the class colours", () => {
  assert.deepEqual(Array.from(maskToRGBA(new Uint8Array([1]))), [255, 0, 124, 255]);
});

test("blendOverlay blends enabled classes only and leaves background untouched", () => {
  const rgba = new Uint8ClampedArray([100, 100, 100, 255, 100, 100, 100, 255]);
  const mask = new Uint8Array([0, 1]);
  const out = blendOverlay(rgba, mask, 2, 1, { alpha: 0.5, enabled: [1], contours: false });
  assert.deepEqual(Array.from(out.slice(0, 4)), [100, 100, 100, 255]);
  assert.deepEqual(Array.from(out.slice(4, 8)), [177, 50, 112, 255]);
  const none = blendOverlay(rgba, mask, 2, 1, { alpha: 0.5, enabled: [0], contours: true });
  assert.deepEqual(Array.from(none), Array.from(rgba));
});

test("blendOverlay outlines region edges in white", () => {
  // 3x3 with a single oil pixel in the middle: the pixel itself is an edge.
  const rgba = new Uint8ClampedArray(9 * 4).fill(10);
  const mask = new Uint8Array([0, 0, 0, 0, 1, 0, 0, 0, 0]);
  const out = blendOverlay(rgba, mask, 3, 3, { alpha: 0.5, enabled: [1], contours: true });
  assert.deepEqual(Array.from(out.slice(16, 19)), [255, 255, 255]);
  assert.deepEqual(Array.from(out.slice(0, 3)), [10, 10, 10]);
});

test("boxDownsampleRGBA averages each source block", () => {
  // 4x2 -> 2x1: left block (10, 20, 30, 40), right block (100, 100, 100, 100)
  const px = (v) => [v, v, v, 255];
  const src = new Uint8ClampedArray([...px(10), ...px(20), ...px(100), ...px(100), ...px(30), ...px(40), ...px(100), ...px(100)]);
  assert.deepEqual(Array.from(boxDownsampleRGBA(src, 4, 2, 2, 1)), [25, 25, 25, 255, 100, 100, 100, 255]);
});

test("boxDownsampleRGBA handles non-integer ratios without gaps", () => {
  const src = new Uint8ClampedArray(7 * 5 * 4).fill(200);
  const out = boxDownsampleRGBA(src, 7, 5, 3, 2);
  assert.ok(out.every((v) => v === 200));
});

test("unorientRGBA reverses every EXIF orientation", () => {
  // Stored 3x2 image, pixel value = index.
  const W = 3, H = 2;
  const stored = new Uint8ClampedArray(W * H * 4);
  for (let i = 0; i < W * H; i++) stored.fill(i, i * 4, i * 4 + 4);
  const at = (img, w, x, y) => img[(y * w + x) * 4];
  // Forward transforms as a browser applies them: oriented(u, v) = stored(x, y).
  const forward = {
    2: (x, y) => [W - 1 - x, y, W, H], 3: (x, y) => [W - 1 - x, H - 1 - y, W, H],
    4: (x, y) => [x, H - 1 - y, W, H], 5: (x, y) => [y, x, H, W],
    6: (x, y) => [H - 1 - y, x, H, W], 7: (x, y) => [H - 1 - y, W - 1 - x, H, W],
    8: (x, y) => [y, W - 1 - x, H, W],
  };
  for (const [o, f] of Object.entries(forward)) {
    const [, , ow, oh] = f(0, 0);
    const oriented = new Uint8ClampedArray(ow * oh * 4);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const [u, v] = f(x, y);
      oriented.fill(at(stored, W, x, y), (v * ow + u) * 4, (v * ow + u) * 4 + 4);
    }
    const back = unorientRGBA(oriented, ow, oh, Number(o));
    assert.equal(back.width, W, `orientation ${o} width`);
    assert.deepEqual(Array.from(back.data), Array.from(stored), `orientation ${o}`);
  }
});
