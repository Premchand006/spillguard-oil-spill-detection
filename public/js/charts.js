// Two small charts, drawn as SVG/HTML without a charting library.
// 1. Coverage per detection class against its alert and critical thresholds.
// 2. Oil coverage for each saved scan, against the current oil threshold.

import { CLASSES } from "./engine.js";

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const hex = (rgb) => "#" + rgb.map((v) => v.toString(16).padStart(2, "0")).join("");
const pct = (v) => `${v.toFixed(2)}%`;

// Round a maximum up to 1, 2, 2.5 or 5 x 10^n so the axis ends on a clean number.
// Coverage is a share of the scene, so the axis never goes past 100%.
function niceMax(v) {
  if (v <= 0) return 1;
  if (v >= 50) return 100;
  const p = 10 ** Math.floor(Math.log10(v));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * p >= v) return m * p;
  return 10 * p;
}

function attachTooltip(root) {
  let tip = root.querySelector(".tip");
  if (!tip) {
    tip = document.createElement("div");
    tip.className = "tip";
    tip.setAttribute("role", "status");
    tip.hidden = true;
    root.appendChild(tip);
  }
  const show = (el, evt) => {
    tip.innerHTML = el.dataset.tip;
    tip.hidden = false;
    const box = root.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    const x = evt && evt.clientX ? evt.clientX - box.left : r.left - box.left + r.width / 2;
    const y = r.top - box.top;
    tip.style.left = `${Math.min(Math.max(x, 80), box.width - 80)}px`;
    tip.style.top = `${y}px`;
  };
  const hide = () => { tip.hidden = true; };
  root.querySelectorAll("[data-tip]").forEach((el) => {
    el.addEventListener("pointerenter", (e) => show(el, e));
    el.addEventListener("pointermove", (e) => show(el, e));
    el.addEventListener("pointerleave", hide);
    el.addEventListener("focus", () => show(el));
    el.addEventListener("blur", hide);
  });
}

/** Horizontal bars for the three detection classes, with threshold marks. */
export function renderCoverage(root, stats, thresholds) {
  const rows = CLASSES.filter((c) => c.id !== 0);
  const max = niceMax(Math.max(...rows.map((c) => Math.max(stats[c.name].percentage, thresholds[c.name] * 2))) * 1.05);
  const at = (v) => `${Math.min(100, (v / max) * 100)}%`;

  root.innerHTML = `
    <div class="cov">
      ${rows.map((c) => {
        const s = stats[c.name], t = thresholds[c.name];
        const state = s.percentage > t * 2 ? "critical" : s.percentage > t ? "alert" : "clear";
        const tip = `<strong>${esc(c.label)}</strong><br>${pct(s.percentage)} of the scene, ${s.count.toLocaleString()} px<br>` +
                    `Alert above ${t.toFixed(1)}%, critical above ${(t * 2).toFixed(1)}%`;
        return `
        <div class="cov-row" data-state="${state}">
          <span class="cov-name"><i class="swatch" style="--c:${hex(c.rgb)}"></i>${esc(c.label)}</span>
          <span class="cov-track" role="img" tabindex="0" data-tip="${esc(tip)}"
                aria-label="${esc(c.label)} ${pct(s.percentage)}, alert threshold ${t.toFixed(1)}%">
            <span class="cov-bar" style="width:${at(s.percentage)};--c:${hex(c.rgb)}"></span>
            <span class="cov-mark cov-mark-alert" style="left:${at(t)}"></span>
            <span class="cov-mark cov-mark-critical" style="left:${at(t * 2)}"></span>
          </span>
          <span class="cov-val">${pct(s.percentage)}</span>
        </div>`;
      }).join("")}
      <div class="cov-axis" aria-hidden="true">
        <span style="left:0">0%</span><span style="left:50%">${+(max / 2).toFixed(2)}%</span><span style="left:100%">${+max.toFixed(2)}%</span>
      </div>
      <p class="cov-key"><span class="key-alert"></span>Alert threshold <span class="key-critical"></span>Critical (2× threshold)</p>
    </div>`;
  attachTooltip(root);
}

/**
 * Column per saved scan (oldest left), oil coverage, with the oil threshold as
 * a reference line. Drawn at the container's real width so text stays at its
 * set size; redrawn when the container resizes.
 */
export function renderHistoryChart(root, records, threshold) {
  const draw = () => {
    const W = Math.max(280, Math.round(root.clientWidth)), H = 220, L = 44, R = 8, T = 10, B = 26;
    const vals = records.map((r) => r.statistics["Oil Spill"].percentage);
    const max = niceMax(Math.max(...vals, threshold) * 1.1);
    const y = (v) => T + (H - T - B) * (1 - v / max);
    const slot = (W - L - R) / records.length;
    const bw = Math.max(2, Math.min(24, slot - 2));
    const ticks = [0, max / 2, max];
    const oil = hex(CLASSES[1].rgb);

    const cols = records.map((r, i) => {
      const v = vals[i];
      const x = L + i * slot + (slot - bw) / 2;
      const top = y(v), base = y(0);
      const h = Math.max(0, base - top);
      const rr = Math.min(4, bw / 2, h);
      // Rounded at the data end, square at the baseline.
      const d = h <= 0 ? "" :
        `M${x},${base}V${top + rr}Q${x},${top} ${x + rr},${top}H${x + bw - rr}Q${x + bw},${top} ${x + bw},${top + rr}V${base}Z`;
      const when = new Date(r.datetime).toLocaleString();
      const tip = `<strong>${esc(r.image_name)}</strong><br>${esc(when)}<br>Oil spill ${pct(v)}`;
      return `<g class="col" role="img" tabindex="0" data-tip="${esc(tip)}" aria-label="${esc(r.image_name)}, oil spill ${pct(v)}">
        <rect class="hit" x="${L + i * slot}" y="${T}" width="${slot}" height="${H - T - B}"></rect>
        ${d ? `<path d="${d}" fill="${oil}"></path>` : ""}
      </g>`;
    }).join("");

    root.innerHTML = `
      <svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" class="hist-svg" role="group" aria-label="Oil spill coverage for each saved scan">
        ${ticks.map((t) => `<line class="grid" x1="${L}" x2="${W - R}" y1="${y(t)}" y2="${y(t)}"></line>
          <text class="tick" x="${L - 8}" y="${y(t) + 4}" text-anchor="end">${+t.toFixed(2)}%</text>`).join("")}
        ${cols}
        <line class="ref" x1="${L}" x2="${W - R}" y1="${y(threshold)}" y2="${y(threshold)}"></line>
        <text class="tick" x="${L}" y="${H - 6}">Oldest</text>
        <text class="tick" x="${W - R}" y="${H - 6}" text-anchor="end">Latest</text>
      </svg>
      <p class="cov-key"><span class="key-ref"></span>Current oil spill alert threshold, ${threshold.toFixed(1)}%</p>`;
    attachTooltip(root);
  };
  draw();
  historyObserver?.disconnect();
  let last = root.clientWidth;
  historyObserver = new ResizeObserver(() => {
    if (!root.isConnected) { historyObserver.disconnect(); return; }
    if (Math.abs(root.clientWidth - last) < 4) return;
    last = root.clientWidth;
    draw();
  });
  historyObserver.observe(root);
}

let historyObserver = null;
