// Detection records: shape, CSV export and summary figures. Pure functions.

const pad = (n) => String(n).padStart(2, "0");

/** Local time as YYYYMMDD_HHMMSS, the format the Streamlit app used. */
export function stampFor(date) {
  return (
    `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}_` +
    `${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
  );
}

export function makeRecord({ imageName, stats, alerts, thresholds, originalSize, date = new Date() }) {
  return {
    timestamp: stampFor(date),
    datetime: date.toISOString(),
    image_name: imageName,
    statistics: stats,
    alerts,
    alert_count: alerts.length,
    has_critical: alerts.some((a) => a.severity === "CRITICAL"),
    thresholds: { ...thresholds },
    original_size: originalSize,
    model_size: [256, 256],
  };
}

export const CSV_HEADER = [
  "Timestamp", "DateTime", "Image", "Oil Spill (%)", "Look-alike (%)",
  "Ship/Wake (%)", "Background (%)", "Alerts", "Has Critical",
];

// Quote every field that needs it, and neutralise leading = + - @ so a
// spreadsheet never evaluates a file name as a formula.
export function csvField(value) {
  let s = String(value ?? "");
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[",\r\n']/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(records) {
  const lines = [CSV_HEADER.join(",")];
  for (const r of records) {
    const st = r.statistics;
    lines.push([
      r.timestamp, r.datetime, r.image_name,
      st["Oil Spill"].percentage.toFixed(2),
      st["Look-alike"].percentage.toFixed(2),
      st["Ship/Wake"].percentage.toFixed(2),
      st["Background"].percentage.toFixed(2),
      r.alert_count, r.has_critical ? "Yes" : "No",
    ].map(csvField).join(","));
  }
  return lines.join("\r\n") + "\r\n";
}

export function summarize(records) {
  const total = records.length;
  if (!total) return null;
  const oil = records.map((r) => r.statistics["Oil Spill"].percentage);
  const withAlerts = records.filter((r) => r.alert_count > 0).length;
  return {
    total,
    totalAlerts: records.reduce((a, r) => a + r.alert_count, 0),
    critical: records.filter((r) => r.has_critical).length,
    // Share of scans that raised at least one alert.
    alertRate: (withAlerts / total) * 100,
    oilMean: oil.reduce((a, b) => a + b, 0) / total,
    oilMax: Math.max(...oil),
    oilMin: Math.min(...oil),
  };
}
