import type { TraceEvent } from "../protocol/trace-types.js";
import type { TraceFile } from "./trace-reader.js";
import type { TraceSummary } from "./summary.js";

function escapeHtml(value: string | number): string {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function eventDetails(event: TraceEvent): string {
  const dropped =
    event.droppedObservations === undefined
      ? ""
      : `${event.droppedObservations} observations dropped`;
  const references = Object.values(event.refs ?? {}).join(", ");
  const transitions = (event.transitions ?? [])
    .map((item) => `${item.entity}: ${item.from} → ${item.to}`)
    .join("; ");
  return [dropped, references, transitions]
    .filter((value) => value.length > 0)
    .join(" · ");
}

export function renderHtml(trace: TraceFile, summary: TraceSummary): string {
  const anomalyRows =
    summary.anomalies.length === 0
      ? '<p class="empty">No lifecycle anomalies were recorded.</p>'
      : `<table><thead><tr><th>Severity</th><th>Code</th><th>Count</th><th>First event</th></tr></thead><tbody>${summary.anomalies
          .map(
            (item) =>
              `<tr><td><span class="badge ${escapeHtml(item.severity)}">${escapeHtml(item.severity)}</span></td><td><code>${escapeHtml(item.code)}</code></td><td>${item.count}</td><td>#${item.firstSeq}</td></tr>`,
          )
          .join("")}</tbody></table>`;
  const timelineRows = trace.events
    .map(
      (event) =>
        `<tr><td>#${event.seq}</td><td>${event.atMs} ms</td><td>${escapeHtml(event.direction)}</td><td>${escapeHtml(event.kind)}</td><td>${escapeHtml(event.method ?? "—")}</td><td>${escapeHtml(eventDetails(event) || "—")}</td><td>${escapeHtml(event.anomalies.join(", ") || "—")}</td></tr>`,
    )
    .join("");
  const completeness = summary.complete ? "Complete" : "Incomplete";

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Codex App Server Flight Report</title>
<style>
:root{color-scheme:dark;--bg:#0b1020;--panel:#151d31;--line:#293653;--text:#eef3ff;--muted:#9eabc4;--accent:#78d5c5;--error:#ff8f9c;--warning:#ffd479}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:15px/1.5 system-ui,sans-serif}main{max-width:1180px;margin:auto;padding:40px 24px 80px}h1{font-size:clamp(2rem,5vw,3.6rem);line-height:1.05;margin:.2em 0}h2{margin-top:2.2rem}.eyebrow{color:var(--accent);font-weight:700;letter-spacing:.12em;text-transform:uppercase}.lede,.muted{color:var(--muted)}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:12px;margin:28px 0}.card{background:var(--panel);border:1px solid var(--line);border-radius:14px;padding:18px}.metric{font-size:1.8rem;font-weight:750}.table-wrap{overflow:auto;border:1px solid var(--line);border-radius:14px}table{width:100%;border-collapse:collapse;background:var(--panel)}th,td{padding:12px 14px;text-align:left;border-bottom:1px solid var(--line);vertical-align:top}th{color:var(--muted);font-size:.78rem;text-transform:uppercase;letter-spacing:.08em}code{color:var(--accent)}.badge{padding:.2em .55em;border-radius:999px;background:#25314a}.badge.error{color:var(--error)}.badge.warning{color:var(--warning)}.badge.info{color:var(--accent)}.empty{padding:20px;background:var(--panel);border-radius:14px}.privacy{margin-top:32px;padding:18px;border-left:4px solid var(--accent);background:var(--panel)}@media(max-width:700px){main{padding:24px 14px}th,td{padding:10px 9px}}
</style>
</head>
<body>
<main>
<p class="eyebrow">Value-free protocol diagnostics</p>
<h1>Codex App Server Flight Report</h1>
<p class="lede">A local lifecycle view generated from sanitized trace format v${summary.traceFormatVersion}. Capture status: <strong>${completeness}</strong>.</p>
<section class="grid" aria-label="Capture summary">
<div class="card"><div class="muted">Events</div><div class="metric">${summary.eventCount}</div></div>
<div class="card"><div class="muted">Duration</div><div class="metric">${summary.durationMs} ms</div></div>
<div class="card"><div class="muted">Anomaly types</div><div class="metric">${summary.anomalies.length}</div></div>
<div class="card"><div class="muted">Open at exit</div><div class="metric">${summary.openAtExitCount}</div></div>
<div class="card"><div class="muted">Transitions</div><div class="metric">${summary.transitionCount}</div></div>
<div class="card"><div class="muted">Observed bytes</div><div class="metric">${summary.payloadBytes}</div></div>
</section>
<section><h2>Anomalies</h2>${anomalyRows}</section>
<section><h2>Lifecycle timeline</h2><div class="table-wrap"><table><thead><tr><th>Event</th><th>Time</th><th>Direction</th><th>Kind</th><th>Method</th><th>References and transitions</th><th>Anomalies</th></tr></thead><tbody>${timelineRows}</tbody></table></div></section>
<aside class="privacy"><strong>Privacy:</strong> This report contains only reviewed protocol vocabulary, structural metadata, bounded aliases, relative timing, and anomaly classifications. It contains no raw prompts, commands, paths, tokens, responses, or original identifiers.</aside>
</main>
</body>
</html>
`;
}
