import { test } from "node:test";
import assert from "node:assert/strict";

import { checkAlerts, DEFAULT_THRESHOLDS } from "../public/js/alerts.js";
import { csvField, toCsv, summarize, stampFor, makeRecord } from "../public/js/records.js";

const stats = (oil, look, ship) => ({
  "Background": { count: 0, percentage: 100 - oil - look - ship },
  "Oil Spill": { count: 0, percentage: oil },
  "Look-alike": { count: 0, percentage: look },
  "Ship/Wake": { count: 0, percentage: ship },
});

test("no alerts when every class is at or below its threshold", () => {
  assert.deepEqual(checkAlerts(stats(5, 10, 3), DEFAULT_THRESHOLDS), []);
});

test("all three classes can alert, oil first, look-alike and ship after", () => {
  const a = checkAlerts(stats(6, 25, 4), DEFAULT_THRESHOLDS);
  assert.deepEqual(a.map((x) => [x.class, x.severity]), [
    ["Oil Spill", "WARNING"],
    ["Look-alike", "CRITICAL"],
    ["Ship/Wake", "WARNING"],
  ]);
});

test("severity is CRITICAL only above twice the threshold", () => {
  assert.equal(checkAlerts(stats(10, 0, 0), DEFAULT_THRESHOLDS)[0].severity, "WARNING");
  assert.equal(checkAlerts(stats(10.01, 0, 0), DEFAULT_THRESHOLDS)[0].severity, "CRITICAL");
});

test("a zero threshold alerts on any coverage", () => {
  const a = checkAlerts(stats(0.01, 0, 0), { "Oil Spill": 0, "Look-alike": 10, "Ship/Wake": 3 });
  assert.equal(a.length, 1);
  assert.equal(a[0].severity, "CRITICAL");
});

test("csvField quotes separators and defuses formulas", () => {
  assert.equal(csvField("scene.png"), "scene.png");
  assert.equal(csvField('a,"b".png'), '"a,""b"".png"');
  assert.equal(csvField("=HYPERLINK(1)"), `"'=HYPERLINK(1)"`);
  assert.equal(csvField("-2.png"), `"'-2.png"`);
});

test("toCsv writes a header and one row per record", () => {
  const r = makeRecord({
    imageName: "a.png", stats: stats(1, 2, 3), alerts: [], thresholds: DEFAULT_THRESHOLDS,
    originalSize: [10, 10], date: new Date(2026, 0, 2, 3, 4, 5),
  });
  const lines = toCsv([r]).trim().split("\r\n");
  assert.equal(lines.length, 2);
  assert.match(lines[1], /^20260102_030405,/);
  assert.match(lines[1], /,1\.00,2\.00,3\.00,94\.00,0,No$/);
});

test("stampFor uses local time in the Streamlit format", () => {
  assert.equal(stampFor(new Date(2025, 11, 31, 23, 59, 7)), "20251231_235907");
});

test("summarize reports the share of scans with alerts, never above 100%", () => {
  const recs = [
    { statistics: stats(12, 0, 0), alert_count: 3, has_critical: true },
    { statistics: stats(0, 0, 0), alert_count: 0, has_critical: false },
  ];
  const s = summarize(recs);
  assert.equal(s.total, 2);
  assert.equal(s.totalAlerts, 3);
  assert.equal(s.critical, 1);
  assert.equal(s.alertRate, 50);
  assert.equal(s.oilMax, 12);
  assert.equal(s.oilMin, 0);
  assert.equal(summarize([]), null);
});
