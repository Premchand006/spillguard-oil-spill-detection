// Threshold alerts, ported from AlertSystem in the Streamlit app.

export const DEFAULT_THRESHOLDS = Object.freeze({
  "Oil Spill": 5.0,
  "Look-alike": 10.0,
  "Ship/Wake": 3.0,
});

const PRIORITY = { "Oil Spill": 1, "Look-alike": 2, "Ship/Wake": 3 };
const LABEL = { "Oil Spill": "Oil spill", "Look-alike": "Look-alike", "Ship/Wake": "Ship / wake" };

/**
 * Compare per-class coverage with thresholds. A class alerts when its coverage
 * is strictly above the threshold, and is CRITICAL above twice the threshold.
 * Sorted by priority, then by coverage (highest first).
 */
export function checkAlerts(stats, thresholds) {
  const alerts = [];
  for (const [name, threshold] of Object.entries(thresholds)) {
    const s = stats[name];
    if (!s) continue;
    const pct = s.percentage;
    if (!(pct > threshold)) continue;
    alerts.push({
      class: name,
      percentage: pct,
      threshold,
      severity: pct > threshold * 2 ? "CRITICAL" : "WARNING",
      priority: PRIORITY[name] ?? 4,
      message: `${LABEL[name] ?? name} covers ${pct.toFixed(2)}% of the scene (threshold ${formatThreshold(threshold)}%)`,
    });
  }
  alerts.sort((a, b) => a.priority - b.priority || b.percentage - a.percentage);
  return alerts;
}

export function formatThreshold(v) {
  return Number.isInteger(v) ? v.toFixed(1) : String(v);
}
