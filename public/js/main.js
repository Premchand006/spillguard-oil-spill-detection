import {
  IMG_SIZE, CLASSES, resizeLinearRGB, toNCHW, argmaxMask, resizeMaskNearest,
  computeStatistics, maskToRGBA, blendOverlay,
} from "./engine.js";
import { checkAlerts } from "./alerts.js";
import { decodeFile, scaleForDisplay, DecodeError } from "./decode.js";
import { makeRecord, toCsv, summarize } from "./records.js";
import { addDetection, listDetections, clearDetections } from "./store.js";
import { renderCoverage, renderHistoryChart } from "./charts.js";
import { loadModel, infer, engineLabel } from "./runtime.js";

const MAX_DISPLAY = 2048; // long side of the overlay and mask shown and downloaded
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

let current = null; // the analysed scene
let busy = false;

// ---------------------------------------------------------------- settings
function settings() {
  const form = $("settings");
  return {
    thresholds: {
      "Oil Spill": parseFloat($("th-oil").value),
      "Look-alike": parseFloat($("th-look").value),
      "Ship/Wake": parseFloat($("th-ship").value),
    },
    alpha: parseFloat($("alpha").value),
    contours: $("contours").checked,
    enabled: [...form.querySelectorAll('input[name="class"]:checked')].map((i) => Number(i.value)).sort(),
    autosave: $("autosave").checked,
  };
}

function wireSettings() {
  const outputs = [
    ["th-oil", (v) => `${v.toFixed(1)}%`], ["th-look", (v) => `${v.toFixed(1)}%`],
    ["th-ship", (v) => `${v.toFixed(1)}%`], ["alpha", (v) => v.toFixed(2)],
  ];
  for (const [id, fmt] of outputs) {
    const input = $(id);
    const sync = () => { $(`${id}-out`).value = fmt(parseFloat(input.value)); };
    sync();
    input.addEventListener("input", sync);
  }
  $("settings").addEventListener("input", (e) => {
    if (!current) return;
    if (e.target.id.startsWith("th-")) renderFindings();
    else if (e.target.id !== "autosave") scheduleOverlay();
  });
  $("settings").addEventListener("submit", (e) => e.preventDefault());
}

// ---------------------------------------------------------------- engine status
function setEngine(state, text) {
  $("engine").dataset.state = state;
  $("engineText").textContent = text;
}

function progressHandler(meter = true) {
  return ({ phase, received, total }) => {
    if (phase === "download") {
      const mb = (n) => (n / 1e6).toFixed(1);
      const share = total ? Math.round((received / total) * 100) : null;
      setEngine("loading", share !== null ? `Downloading model ${share}%` : `Downloading model ${mb(received)} MB`);
      if (meter) {
        setMeter(share);
        $("busyTitle").textContent = "Downloading the model";
        $("busyNote").textContent = total
          ? `${mb(received)} of ${mb(total)} MB. This happens once; later visits load it from the browser cache.`
          : `${mb(received)} MB received.`;
      }
    } else if (phase === "init") {
      setEngine("loading", "Starting model…");
      if (meter) { $("busyTitle").textContent = "Starting the model"; $("busyNote").textContent = ""; setMeter(null); }
    }
  };
}

function setMeter(share) {
  const m = $("meter");
  if (share === null) {
    m.classList.add("indeterminate");
    m.removeAttribute("aria-valuenow");
    $("meterBar").style.width = "";
  } else {
    m.classList.remove("indeterminate");
    m.setAttribute("aria-valuenow", String(share));
    $("meterBar").style.width = `${share}%`;
  }
}

async function warmModel() {
  try {
    await loadModel(progressHandler(false));
    setEngine("ready", "Model ready");
  } catch {
    setEngine("error", "Model not loaded yet");
  }
}

// ---------------------------------------------------------------- frame states
function showFrame(which) {
  $("drop").hidden = which !== "drop";
  $("busy").hidden = which !== "busy";
  $("views").hidden = which !== "views";
  $("results").hidden = which !== "views";
  $("guide").hidden = which === "views";
}

// ---------------------------------------------------------------- detection
async function analyse(file) {
  if (busy) { toast("A scene is still being analysed. Wait for it to finish."); return; }
  busy = true;
  const previous = current ? "views" : "drop";
  showFrame("busy");
  $("busyTitle").textContent = "Reading the image";
  $("busyNote").textContent = file.name;
  setMeter(null);

  try {
    const sessionReady = loadModel(progressHandler(true));
    sessionReady.catch(() => {}); // handled below; avoids an unhandled rejection if decoding fails first
    const scene = await decodeFile(file);
    await sessionReady;
    setEngine("ready", "Model ready");

    $("busyTitle").textContent = "Analysing scene";
    $("busyNote").textContent = file.name;
    setMeter(null);

    const rgb = resizeLinearRGB(scene.data, scene.width, scene.height, 4, IMG_SIZE, IMG_SIZE);
    const { logits, ms } = await infer(toNCHW(rgb));
    const maskModel = argmaxMask(logits);
    const stats = computeStatistics(maskModel);

    const display = scaleForDisplay(scene, MAX_DISPLAY);
    const mask = resizeMaskNearest(maskModel, IMG_SIZE, IMG_SIZE, display.width, display.height);

    current = {
      name: file.name, bytes: file.size, display, mask, stats, ms,
      sourceSize: [scene.sourceHeight, scene.sourceWidth],
      analysedSize: [scene.height, scene.width],
      notes: scene.notes,
    };

    drawImage($("cvOriginal"), display.data, display.width, display.height);
    drawImage($("cvMask"), maskToRGBA(mask), display.width, display.height);
    $("capOriginal").textContent = `Original, ${scene.sourceWidth} × ${scene.sourceHeight} px`;
    drawOverlay();
    renderFindings();
    showFrame("views");
    const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
    $("frame").scrollIntoView({ block: "start", behavior: still ? "auto" : "smooth" });
  } catch (err) {
    busy = false;
    showFrame(previous);
    if (!(err instanceof DecodeError)) setEngine("error", "Model error, try again");
    toast(err.message || String(err), true);
    if (!(err instanceof DecodeError)) console.error(err);
    return;
  }
  busy = false;
  // save() snapshots the canvases synchronously, so a new scene can start straight away.
  if (settings().autosave) save();
  else toast("Scene analysed");
}

function drawImage(canvas, rgba, w, h) {
  canvas.width = w; canvas.height = h;
  canvas.getContext("2d").putImageData(new ImageData(rgba, w, h), 0, 0);
}

let overlayFrame = 0;
function scheduleOverlay() {
  cancelAnimationFrame(overlayFrame);
  overlayFrame = requestAnimationFrame(drawOverlay);
}

function drawOverlay() {
  const s = settings();
  const { display, mask } = current;
  const px = blendOverlay(display.data, mask, display.width, display.height, s);
  drawImage($("cvOverlay"), px, display.width, display.height);
  $("capOverlay").textContent = `Overlay at ${s.alpha.toFixed(2)} opacity${s.contours ? ", outlined" : ""}`;
}

const ICONS = {
  clear: '<svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="9" fill="none" stroke="currentColor" stroke-width="2"/><path d="M6 10.5l2.7 2.7L14.5 7.5" fill="none" stroke="currentColor" stroke-width="2"/></svg>',
  warning: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 2l9 16H1z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/><path d="M10 8v4M10 14.5v.5" stroke="currentColor" stroke-width="2"/></svg>',
  critical: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M6.5 1.5h7l5 5v7l-5 5h-7l-5-5v-7z" fill="currentColor"/><path d="M10 5.5v5.5M10 13.5v1" stroke="#fff" stroke-width="2"/></svg>',
};

function renderFindings() {
  const s = settings();
  const { stats } = current;
  const alerts = checkAlerts(stats, s.thresholds);
  const level = alerts.some((a) => a.severity === "CRITICAL") ? "critical" : alerts.length ? "warning" : "clear";
  const oil = stats["Oil Spill"].percentage;
  let head;
  if (level === "clear") {
    head = `No class above its threshold. Oil spill covers ${oil.toFixed(2)}% of the scene.`;
  } else if (level === "critical") {
    head = alerts.some((a) => a.class === "Oil Spill" && a.severity === "CRITICAL") ? "Oil spill, critical coverage" : "Critical coverage";
  } else {
    head = alerts[0].class === "Oil Spill" ? "Possible oil spill" : `${alerts.length} class${alerts.length > 1 ? "es" : ""} above threshold`;
  }

  const el = $("status");
  el.dataset.level = level;
  el.innerHTML = `<p class="status-head">${ICONS[level]}<span>${esc(head)}</span></p>` + (alerts.length
    ? `<ul>${alerts.map((a) => `<li><span class="sev">${a.severity === "CRITICAL" ? "Critical" : "Warning"}:</span> ${esc(a.message)}</li>`).join("")}</ul>`
    : "");

  renderCoverage($("coverage"), stats, s.thresholds);

  $("classRows").innerHTML = CLASSES.map((c) => {
    const st = stats[c.name];
    return `<tr><td><span class="name"><i class="swatch" style="--c:rgb(${c.rgb.join(",")})"></i>${esc(c.label)}</span></td>
      <td class="num">${st.percentage.toFixed(2)}%</td><td class="num">${st.count.toLocaleString()}</td></tr>`;
  }).join("");

  const [sh, sw] = current.sourceSize, [ah, aw] = current.analysedSize;
  const facts = [
    ["File", current.name],
    ["File size", `${(current.bytes / 1e6).toFixed(2)} MB`],
    ["Image size", `${sw} × ${sh} px`],
    ...(sw !== aw || sh !== ah ? [["Analysed at", `${aw} × ${ah} px`]] : []),
    ["Shown and downloaded at", `${current.display.width} × ${current.display.height} px`],
    ["Model input", "256 × 256 px, RGB, bilinear resize"],
    ["Model", "U-Net, ResNet34 encoder, int8"],
    ["Engine", engineLabel()],
    ["Inference time", `${Math.round(current.ms)} ms`],
    ...current.notes.map((n) => ["Note", n]),
  ];
  $("facts").innerHTML = facts.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join("");
}

// ---------------------------------------------------------------- downloads
const baseName = (n) => n.replace(/\.[^/.]+$/, "") || "scene";

function canvasBlob(canvas) {
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Could not encode PNG"))), "image/png"));
}

function download(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = Object.assign(document.createElement("a"), { href: url, download: name });
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

function buildReport() {
  const s = settings();
  return {
    timestamp: new Date().toISOString(),
    image: current.name,
    image_size: current.sourceSize,
    statistics: current.stats,
    alerts: checkAlerts(current.stats, s.thresholds),
    settings: {
      thresholds: s.thresholds,
      overlay_opacity: s.alpha,
      classes_shown: s.enabled,
      outlines: s.contours,
    },
    model: {
      architecture: "U-Net, ResNet34 encoder",
      file: "spillguard.int8.onnx",
      input_size: [IMG_SIZE, IMG_SIZE],
      engine: engineLabel(),
      inference_ms: Math.round(current.ms),
    },
  };
}

async function save() {
  const s = settings();
  const alerts = checkAlerts(current.stats, s.thresholds);
  const record = makeRecord({
    imageName: current.name, stats: current.stats, alerts,
    thresholds: s.thresholds, originalSize: current.sourceSize,
  });
  try {
    const [overlay, mask] = await Promise.all([canvasBlob($("cvOverlay")), canvasBlob($("cvMask"))]);
    await addDetection(record, overlay, mask);
    toast(`Scene analysed and saved to history (${record.timestamp})`);
    refreshHistoryCount();
  } catch (err) {
    console.error(err);
    toast("Scene analysed, but it could not be saved to history. Your browser may be blocking storage; the downloads still work.", true);
  }
}

function wireDownloads() {
  $("dlOverlay").addEventListener("click", async () => download(await canvasBlob($("cvOverlay")), `${baseName(current.name)}_overlay.png`));
  $("dlMask").addEventListener("click", async () => download(await canvasBlob($("cvMask")), `${baseName(current.name)}_mask.png`));
  $("dlReport").addEventListener("click", () => {
    download(new Blob([JSON.stringify(buildReport(), null, 2)], { type: "application/json" }), `${baseName(current.name)}_report.json`);
  });
  $("another").addEventListener("click", () => $("file").click());
}

// ---------------------------------------------------------------- upload
function wireUpload() {
  const input = $("file");
  const drop = $("drop");
  $("choose").addEventListener("click", (e) => { e.stopPropagation(); input.click(); });
  drop.addEventListener("click", (e) => { if (e.target === drop || e.target.closest(".drop-title, .drop-copy, .drop-meta")) input.click(); });
  input.addEventListener("change", () => {
    const f = input.files[0];
    input.value = ""; // let the same file be chosen again
    if (f) analyse(f);
  });

  // Accept drops anywhere on the detection page, highlight the frame.
  const zone = $("panel-detect");
  let depth = 0;
  zone.addEventListener("dragenter", (e) => { if (hasFiles(e)) { depth++; drop.classList.add("over"); } });
  zone.addEventListener("dragleave", () => { depth = Math.max(0, depth - 1); if (!depth) drop.classList.remove("over"); });
  zone.addEventListener("dragover", (e) => { if (hasFiles(e)) { e.preventDefault(); e.dataTransfer.dropEffect = "copy"; } });
  zone.addEventListener("drop", (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    depth = 0;
    drop.classList.remove("over");
    const files = [...e.dataTransfer.files];
    if (files.length > 1) toast("Analysing the first file. Drop one scene at a time.");
    if (files[0]) analyse(files[0]);
  });
  // Stop a missed drop elsewhere from navigating away from the page.
  window.addEventListener("dragover", (e) => e.preventDefault());
  window.addEventListener("drop", (e) => e.preventDefault());
}
const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes("Files");

// ---------------------------------------------------------------- history
let thumbUrls = [];

async function refreshHistoryCount() {
  try {
    const n = (await listDetections()).length;
    $("historyCount").textContent = String(n);
    $("historyCount").hidden = n === 0;
  } catch { /* storage unavailable */ }
}

async function renderHistory() {
  const body = $("historyBody");
  let records;
  try {
    records = await listDetections();
  } catch {
    $("historyActions").hidden = true;
    body.innerHTML = `<div class="empty"><h2>History is unavailable</h2><p>This browser is blocking local storage, for example in a private window. Results can still be downloaded from the detection page.</p></div>`;
    return;
  }
  thumbUrls.forEach(URL.revokeObjectURL);
  thumbUrls = [];
  $("historyActions").hidden = records.length === 0;

  if (!records.length) {
    body.innerHTML = `<div class="empty"><h2>No saved scans yet</h2>
      <p>Every scene you analyse is saved here with its coverage, alerts, overlay and mask, as long as “Save each scan to history” is on.</p>
      <p><button type="button" class="btn btn-primary" id="goDetect">Analyse a scene</button></p></div>`;
    $("goDetect").addEventListener("click", () => selectTab("detect"));
    return;
  }

  const sum = summarize(records);
  const threshold = settings().thresholds["Oil Spill"];
  const url = (blob) => { if (!blob) return ""; const u = URL.createObjectURL(blob); thumbUrls.push(u); return u; };
  const rows = records.slice().reverse().map((r) => {
    const st = r.statistics;
    const flag = r.has_critical ? '<span class="flag flag-critical">Critical</span>'
      : r.alert_count ? '<span class="flag flag-warning">Warning</span>' : "Clear";
    const ov = url(r.overlay), mk = url(r.mask);
    const stem = esc(baseName(r.image_name));
    return `<tr>
      <td>${ov ? `<img src="${ov}" alt="" loading="lazy" />` : ""}</td>
      <td>${esc(new Date(r.datetime).toLocaleString())}</td>
      <td>${esc(r.image_name)}</td>
      <td class="num">${st["Oil Spill"].percentage.toFixed(2)}%</td>
      <td class="num">${st["Look-alike"].percentage.toFixed(2)}%</td>
      <td class="num">${st["Ship/Wake"].percentage.toFixed(2)}%</td>
      <td class="num">${st["Background"].percentage.toFixed(2)}%</td>
      <td class="num">${r.alert_count}</td>
      <td>${flag}</td>
      <td>${ov ? `<a href="${ov}" download="${stem}_overlay.png">Overlay</a>` : ""}${mk ? ` <a href="${mk}" download="${stem}_mask.png">Mask</a>` : ""}</td>
    </tr>`;
  }).join("");

  body.innerHTML = `
    <dl class="stats">
      <div><dt>Scans</dt><dd>${sum.total}</dd></div>
      <div><dt>Alerts raised</dt><dd>${sum.totalAlerts}</dd></div>
      <div><dt>Scans with a critical alert</dt><dd>${sum.critical}</dd></div>
      <div><dt>Scans with any alert</dt><dd>${sum.alertRate.toFixed(1)}%</dd></div>
      <div><dt>Mean oil coverage</dt><dd>${sum.oilMean.toFixed(2)}%</dd></div>
      <div><dt>Highest oil coverage</dt><dd>${sum.oilMax.toFixed(2)}%</dd></div>
      <div><dt>Lowest oil coverage</dt><dd>${sum.oilMin.toFixed(2)}%</dd></div>
    </dl>
    <h2>Oil spill coverage per scan</h2>
    <div class="hist-chart" id="histChart"></div>
    <h2>Saved scans, newest first</h2>
    <div class="table-wrap">
      <table class="data history-table">
        <thead><tr>
          <th scope="col"><span class="visually-hidden">Overlay</span></th>
          <th scope="col">Analysed</th><th scope="col">Image</th>
          <th scope="col" class="num">Oil spill</th><th scope="col" class="num">Look-alike</th>
          <th scope="col" class="num">Ship / wake</th><th scope="col" class="num">Background</th>
          <th scope="col" class="num">Alerts</th><th scope="col">Status</th><th scope="col">Images</th>
        </tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>`;
  renderHistoryChart($("histChart"), records, threshold);
}

function wireHistory() {
  $("exportCsv").addEventListener("click", async () => {
    download(new Blob([toCsv(await listDetections())], { type: "text/csv;charset=utf-8" }), "spill_detection_history.csv");
  });
  $("exportJson").addEventListener("click", async () => {
    const records = (await listDetections()).map(({ overlay, mask, ...rest }) => rest);
    download(new Blob([JSON.stringify(records, null, 2)], { type: "application/json" }), "spill_detection_history.json");
  });
  $("clearHistory").addEventListener("click", async () => {
    const n = (await listDetections()).length;
    if (!confirm(`Delete all ${n} saved scan${n === 1 ? "" : "s"} from this browser? This can't be undone.`)) return;
    await clearDetections();
    await renderHistory();
    refreshHistoryCount();
    toast("History cleared");
  });
}

// ---------------------------------------------------------------- tabs
const TABS = ["detect", "history", "api"];

function selectTab(name, { focus = false, push = true } = {}) {
  for (const t of TABS) {
    const on = t === name;
    const tab = $(`tab-${t}`);
    tab.setAttribute("aria-selected", String(on));
    tab.tabIndex = on ? 0 : -1;
    $(`panel-${t}`).hidden = !on;
    if (on && focus) tab.focus();
  }
  if (push) history.replaceState(null, "", name === "detect" ? location.pathname : `#${name}`);
  if (name === "history") renderHistory();
}

function wireTabs() {
  TABS.forEach((t, i) => {
    const tab = $(`tab-${t}`);
    tab.addEventListener("click", () => selectTab(t));
    tab.addEventListener("keydown", (e) => {
      const k = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
      if (k) selectTab(TABS[(i + k + TABS.length) % TABS.length], { focus: true });
      else if (e.key === "Home") selectTab(TABS[0], { focus: true });
      else if (e.key === "End") selectTab(TABS[TABS.length - 1], { focus: true });
      else return;
      e.preventDefault();
    });
  });
  const fromHash = () => selectTab(TABS.includes(location.hash.slice(1)) ? location.hash.slice(1) : "detect", { push: false });
  window.addEventListener("hashchange", fromHash);
  fromHash();
}

// ---------------------------------------------------------------- toast
let toastTimer = 0;
function toast(msg, isError = false) {
  const t = $("toast");
  t.textContent = msg;
  t.classList.toggle("error", isError);
  t.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove("show"), isError ? 7000 : 3500);
}

// ---------------------------------------------------------------- start
wireSettings();
wireUpload();
wireDownloads();
wireHistory();
wireTabs();
refreshHistoryCount();

// Fetch the model in the background unless the visitor has asked to save data.
if (!navigator.connection?.saveData) {
  (window.requestIdleCallback || ((cb) => setTimeout(cb, 1200)))(warmModel);
} else {
  setEngine("idle", "Model loads with your first scene");
}
