// Model download and ONNX Runtime Web session.

import * as ort from "../vendor/ort/ort.wasm.min.mjs";
import { IMG_SIZE } from "./engine.js";

// Bump MODEL_VERSION whenever the .onnx file changes: the file is served with
// a one-year immutable cache, so the query string is what forces a refetch.
const MODEL_VERSION = "1";
const MODEL_URL = `model/spillguard.int8.onnx?v=${MODEL_VERSION}`;

export const threads = globalThis.crossOriginIsolated
  ? Math.max(1, Math.min(4, Math.floor((navigator.hardwareConcurrency || 2) / 2)))
  : 1;

ort.env.wasm.wasmPaths = new URL("../vendor/ort/", import.meta.url).href;
ort.env.wasm.numThreads = threads;
ort.env.wasm.proxy = true; // run inference in a worker so the page stays responsive

let session = null;
let pending = null;
let lastEvent = null;
const listeners = new Set();
const emit = (e) => { lastEvent = e; listeners.forEach((fn) => fn(e)); };

/**
 * Download the model and create the session once. Every caller's onProgress
 * hears the shared download, including callers that join it part-way.
 * A failed attempt is forgotten so the next call retries.
 */
export function loadModel(onProgress) {
  if (session) return Promise.resolve(session);
  if (onProgress) {
    listeners.add(onProgress);
    if (pending && lastEvent) onProgress(lastEvent);
  }
  if (!pending) {
    lastEvent = null;
    pending = createSession(emit)
      .then((s) => { session = s; return s; })
      .finally(() => { pending = null; listeners.clear(); });
  }
  return pending;
}

async function createSession(onProgress) {
  let resp;
  try {
    resp = await fetch(MODEL_URL);
  } catch {
    throw new Error("The model could not be downloaded. Check your connection, then try again.");
  }
  if (!resp.ok) throw new Error(`The model could not be downloaded (HTTP ${resp.status}).`);

  const total = Number(resp.headers.get("Content-Length")) || 0;
  let bytes;
  if (resp.body && resp.body.getReader) {
    const reader = resp.body.getReader();
    const chunks = [];
    let received = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      received += value.length;
      onProgress({ phase: "download", received, total });
    }
    bytes = new Uint8Array(received);
    let pos = 0;
    for (const c of chunks) { bytes.set(c, pos); pos += c.length; }
  } else {
    bytes = new Uint8Array(await resp.arrayBuffer());
  }

  onProgress({ phase: "init" });
  try {
    return await ort.InferenceSession.create(bytes, {
      executionProviders: ["wasm"],
      graphOptimizationLevel: "all",
    });
  } catch (e) {
    throw new Error(`The model could not be started in this browser (${e.message || e}).`);
  }
}

/** Run the model on NCHW float data. Resolves to { logits, ms }. */
export async function infer(nchw) {
  const s = await loadModel();
  const input = new ort.Tensor("float32", nchw, [1, 3, IMG_SIZE, IMG_SIZE]);
  const t0 = performance.now();
  const out = await s.run({ [s.inputNames[0]]: input });
  const ms = performance.now() - t0;
  const logits = out[s.outputNames[0]];
  const data = logits.data;
  logits.dispose?.();
  input.dispose?.();
  return { logits: data, ms };
}

export const engineLabel = () =>
  `ONNX Runtime Web ${ort.env.versions?.web ?? ""}, WebAssembly, ${threads} thread${threads > 1 ? "s" : ""}`.replace(" ,", ",");
