// Turn an uploaded file into RGBA pixels.
// PNG / JPEG / BMP go through createImageBitmap with colour management off and
// any EXIF rotation undone, so pixels arrive as stored in the file (what PIL
// hands the Streamlit app). TIFF is decoded with UTIF.js, loaded when needed.

import { boxDownsampleRGBA, unorientRGBA } from "./engine.js";

export const MAX_FILE_BYTES = 200 * 1024 * 1024;
export const MAX_PIXELS = 4096 * 4096; // larger scenes are downsampled first
export const ACCEPTED = ["png", "jpg", "jpeg", "bmp", "tif", "tiff"];

export class DecodeError extends Error {}

const ext = (name) => (name.split(".").pop() || "").toLowerCase();

function isTiff(bytes) {
  return (bytes[0] === 0x49 && bytes[1] === 0x49 && bytes[2] === 0x2a && bytes[3] === 0) ||
         (bytes[0] === 0x4d && bytes[1] === 0x4d && bytes[2] === 0 && bytes[3] === 0x2a);
}

let tiffLibs = null;
function loadScript(src) {
  return new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = src;
    s.onload = resolve;
    s.onerror = () => reject(new DecodeError("Could not load the TIFF decoder. Check your connection and try again."));
    document.head.appendChild(s);
  });
}
function loadTiffLibs() {
  if (!tiffLibs) {
    tiffLibs = loadScript("vendor/pako/pako_inflate.min.js")
      .then(() => loadScript("vendor/utif/UTIF.js"))
      .catch((e) => { tiffLibs = null; throw e; });
  }
  return tiffLibs;
}

/**
 * Decode `file`. Resolves to { data: Uint8ClampedArray (RGBA), width, height,
 * sourceWidth, sourceHeight, notes: string[] }.
 */
export async function decodeFile(file) {
  if (!ACCEPTED.includes(ext(file.name))) {
    throw new DecodeError(`${file.name} is not a supported format. Use PNG, JPG, TIFF or BMP.`);
  }
  if (file.size === 0) throw new DecodeError(`${file.name} is empty.`);
  if (file.size > MAX_FILE_BYTES) {
    throw new DecodeError(`${file.name} is larger than 200 MB. Crop or downsample the scene first.`);
  }

  try {
    const head = new Uint8Array(await file.slice(0, 4).arrayBuffer());
    const decoded = isTiff(head) ? await decodeTiff(file) : await decodeBitmap(file);
    return fitToLimit(decoded);
  } catch (err) {
    if (err instanceof DecodeError) throw err;
    console.error(err);
    throw new DecodeError(`${file.name} could not be read (${err?.message || err}). Try a smaller image or export it as PNG.`);
  }
}

const fitSize = (w, h) => {
  const scale = Math.min(1, Math.sqrt(MAX_PIXELS / (w * h)));
  return [Math.max(1, Math.floor(w * scale)), Math.max(1, Math.floor(h * scale))];
};

function bitmap(source, extra = {}) {
  return createImageBitmap(source, { colorSpaceConversion: "none", premultiplyAlpha: "none", ...extra });
}

// A 2x1 JPEG tagged EXIF orientation 6. If the browser hands it back as 1x2,
// it rotates JPEGs on decode and we have to undo that to match PIL. Checked
// once, because no decode option reliably turns the rotation off.
const ORIENTATION_PROBE = "/9j/4AAQSkZJRgABAQAAAQABAAD/4QAiRXhpZgAATU0AKgAAAAgAAQESAAMAAAABAAYAAAAAAAD/2wBDABALDA4MChAODQ4SERATGCgaGBYWGDEjJR0oOjM9PDkzODdASFxOQERXRTc4UG1RV19iZ2hnPk1xeXBkeFxlZ2P/2wBDARESEhgVGC8aGi9jQjhCY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2P/wAARCAABAAIDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwD0CiiigD//2Q==";
let rotatesJpegs = null;
async function browserRotatesJpegs() {
  if (rotatesJpegs === null) {
    try {
      const bytes = Uint8Array.from(atob(ORIENTATION_PROBE), (c) => c.charCodeAt(0));
      const bmp = await bitmap(new Blob([bytes], { type: "image/jpeg" }));
      rotatesJpegs = bmp.width === 1 && bmp.height === 2;
      bmp.close();
    } catch {
      rotatesJpegs = true; // every current browser rotates; assume so if the probe fails
    }
  }
  return rotatesJpegs;
}

/** EXIF orientation (1-8) of a JPEG, or 1 when absent. Reads the first 128 KB only. */
async function jpegOrientation(file) {
  const b = new DataView(await file.slice(0, 131072).arrayBuffer());
  if (b.byteLength < 4 || b.getUint16(0) !== 0xffd8) return 1;
  let off = 2;
  while (off + 4 <= b.byteLength) {
    const marker = b.getUint16(off);
    const len = b.getUint16(off + 2);
    if (marker === 0xffe1 && off + 10 <= b.byteLength && b.getUint32(off + 4) === 0x45786966) { // "Exif"
      const tiff = off + 10;
      if (tiff + 8 > b.byteLength) return 1;
      const le = b.getUint16(tiff) === 0x4949;
      const ifd = tiff + b.getUint32(tiff + 4, le);
      if (ifd + 2 > b.byteLength) return 1;
      const n = b.getUint16(ifd, le);
      for (let i = 0; i < n; i++) {
        const e = ifd + 2 + i * 12;
        if (e + 12 > b.byteLength) return 1;
        if (b.getUint16(e, le) === 0x0112) return b.getUint16(e + 8, le) || 1;
      }
      return 1;
    }
    if ((marker & 0xff00) !== 0xff00 || marker === 0xffda) return 1; // start of scan: no EXIF
    off += 2 + len;
  }
  return 1;
}

async function decodeBitmap(file) {
  let bmp;
  try {
    bmp = await bitmap(file);
  } catch {
    throw new DecodeError(`${file.name} could not be read as an image. The file may be damaged.`);
  }
  const isJpeg = /\.jpe?g$/i.test(file.name);
  const orientation = isJpeg && (await browserRotatesJpegs()) ? await jpegOrientation(file) : 1;
  const swap = orientation >= 5;
  const width = swap ? bmp.height : bmp.width;   // stored size
  const height = swap ? bmp.width : bmp.height;
  const [w, h] = fitSize(width, height);
  if (w !== width || h !== height) {
    // Let the decoder shrink it so no canvas ever holds the full-size scene.
    const small = await bitmap(bmp, {
      resizeWidth: swap ? h : w, resizeHeight: swap ? w : h, resizeQuality: "high",
    });
    bmp.close();
    bmp = small;
  }
  const canvas = makeCanvas(bmp.width, bmp.height);
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new DecodeError(`${file.name} is too large for this browser to open.`);
  ctx.drawImage(bmp, 0, 0);
  const pixels = ctx.getImageData(0, 0, bmp.width, bmp.height).data;
  const img = unorientRGBA(pixels, bmp.width, bmp.height, orientation);
  bmp.close();
  return {
    data: img.data, width: img.width, height: img.height, sourceWidth: width, sourceHeight: height,
    notes: img.width !== width ? [`Downsampled from ${width}×${height} to ${img.width}×${img.height} before analysis`] : [],
  };
}

async function decodeTiff(file) {
  await loadTiffLibs();
  const UTIF = globalThis.UTIF;
  const buf = await file.arrayBuffer();
  let ifd;
  try {
    const ifds = UTIF.decode(buf);
    ifd = ifds.find((d) => d.t256 && d.t257) || ifds[0];
    UTIF.decodeImage(buf, ifd, ifds);
  } catch {
    throw new DecodeError(`${file.name} could not be decoded. Compressed or tiled TIFF variants are not all supported; try exporting as PNG.`);
  }
  const width = ifd.width, height = ifd.height;
  if (!width || !height || !ifd.data) throw new DecodeError(`${file.name} has no readable image data.`);

  const bps = ifd.t258 ? ifd.t258[0] : 1;
  const spp = ifd.t277 ? ifd.t277[0] : 1;
  const notes = [];
  let rgba;

  if (spp === 1 && (bps === 16 || bps === 32)) {
    rgba = stretchSingleBand(ifd, bps, width, height);
    notes.push(`${bps}-bit single-band TIFF stretched to 8-bit (2nd–98th percentile)`);
  } else {
    try {
      rgba = UTIF.toRGBA8(ifd);
    } catch {
      throw new DecodeError(`${file.name} uses a TIFF pixel layout this tool cannot read. Export it as 8-bit PNG or TIFF.`);
    }
    if (spp > 1) {
      // PIL's convert("RGB") ignores alpha; keep every pixel opaque.
      for (let i = 3; i < rgba.length; i += 4) rgba[i] = 255;
    }
  }

  return {
    data: new Uint8ClampedArray(rgba.buffer, rgba.byteOffset, width * height * 4),
    width, height, sourceWidth: width, sourceHeight: height, notes,
  };
}

function stretchSingleBand(ifd, bps, width, height) {
  const n = width * height;
  const fmt = ifd.t339 ? ifd.t339[0] : 1; // 1 uint, 2 int, 3 float
  const view = new DataView(ifd.data.buffer, ifd.data.byteOffset, ifd.data.byteLength);
  // UTIF converts 16-bit samples to little-endian; 32-bit keeps file order.
  const le = bps === 16 ? true : !!ifd.isLE;
  const vals = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    if (bps === 16) vals[i] = fmt === 2 ? view.getInt16(i * 2, le) : view.getUint16(i * 2, le);
    else vals[i] = fmt === 3 ? view.getFloat32(i * 4, le) : fmt === 2 ? view.getInt32(i * 4, le) : view.getUint32(i * 4, le);
  }
  const finite = vals.filter(Number.isFinite);
  if (!finite.length) throw new DecodeError("The TIFF contains no finite pixel values.");
  // Sample for percentiles so very large rasters stay fast.
  const step = Math.max(1, Math.floor(finite.length / 200000));
  const sample = [];
  for (let i = 0; i < finite.length; i += step) sample.push(finite[i]);
  sample.sort((a, b) => a - b);
  const lo = sample[Math.floor(sample.length * 0.02)];
  const hi = sample[Math.min(sample.length - 1, Math.floor(sample.length * 0.98))];
  const span = hi - lo || 1;
  const out = new Uint8Array(n * 4);
  for (let i = 0; i < n; i++) {
    const v = vals[i];
    const g = Number.isFinite(v) ? Math.round(Math.min(1, Math.max(0, (v - lo) / span)) * 255) : 0;
    const j = i * 4;
    out[j] = g; out[j + 1] = g; out[j + 2] = g; out[j + 3] = 255;
  }
  return out;
}

function fitToLimit(img) {
  const [w, h] = fitSize(img.width, img.height);
  if (w === img.width && h === img.height) return img;
  return {
    ...img,
    data: boxDownsampleRGBA(img.data, img.width, img.height, w, h),
    width: w, height: h,
    notes: [...img.notes, `Downsampled from ${img.width}×${img.height} to ${w}×${h} before analysis`],
  };
}

/** Scale RGBA pixels down so the long side is at most `maxSide` (for display). */
export function scaleForDisplay(img, maxSide) {
  const long = Math.max(img.width, img.height);
  if (long <= maxSide) return { data: img.data, width: img.width, height: img.height };
  const s = maxSide / long;
  const w = Math.max(1, Math.round(img.width * s));
  const h = Math.max(1, Math.round(img.height * s));
  return { data: boxDownsampleRGBA(img.data, img.width, img.height, w, h), width: w, height: h };
}

// OffscreenCanvas where available, a detached <canvas> otherwise.
function makeCanvas(w, h) {
  if (typeof OffscreenCanvas !== "undefined") return new OffscreenCanvas(w, h);
  const c = document.createElement("canvas");
  c.width = w; c.height = h;
  return c;
}
