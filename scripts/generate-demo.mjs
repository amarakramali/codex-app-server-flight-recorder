import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { renderReport } from "../dist/report/render-report.js";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const demoDirectory = join(repositoryRoot, "demo");
const tracePath = join(demoDirectory, "flight.trace.jsonl");
const reportPath = join(demoDirectory, "flight.report.html");
const summaryPath = join(demoDirectory, "flight.summary.json");
const previewPath = join(
  repositoryRoot,
  "docs",
  "assets",
  "flight-recorder-report.svg",
);

const records = [
  {
    formatVersion: 1,
    privacyMode: "value-free",
    toolVersion: "0.1.0",
    transport: "stdio",
    type: "header",
  },
  {
    anomalies: [],
    atMs: 0,
    direction: "client-to-server",
    kind: "client-request",
    method: "initialize",
    methodKnown: true,
    payloadBytes: 126,
    refs: { request: "request-1" },
    seq: 1,
    shape: [
      { path: "id", type: "number" },
      { path: "method", type: "string" },
      { path: "params.clientInfo.name", type: "string" },
      { path: "params.clientInfo.version", type: "string" },
    ],
    transitions: [
      { entity: "connection", from: "opened", to: "initialize-seen" },
      { entity: "request-1", from: "new", to: "pending" },
    ],
    type: "event",
  },
  {
    anomalies: [],
    atMs: 24,
    direction: "server-to-client",
    kind: "response-result",
    payloadBytes: 72,
    refs: { request: "request-1" },
    seq: 2,
    shape: [
      { path: "id", type: "number" },
      { path: "result", type: "object" },
    ],
    transitions: [{ entity: "request-1", from: "pending", to: "resolved" }],
    type: "event",
  },
  {
    anomalies: [],
    atMs: 31,
    direction: "client-to-server",
    kind: "notification",
    method: "initialized",
    methodKnown: true,
    payloadBytes: 36,
    seq: 3,
    shape: [
      { path: "method", type: "string" },
      { path: "params", type: "object" },
    ],
    transitions: [
      {
        entity: "connection",
        from: "initialize-seen",
        to: "initialized-seen",
      },
    ],
    type: "event",
  },
  {
    anomalies: [],
    atMs: 84,
    direction: "client-to-server",
    kind: "client-request",
    method: "thread/start",
    methodKnown: true,
    payloadBytes: 148,
    refs: { request: "request-2", thread: "thread-1" },
    seq: 4,
    shape: [
      { path: "id", type: "number" },
      { path: "method", type: "string" },
      { path: "params", type: "object" },
    ],
    transitions: [
      { entity: "request-2", from: "new", to: "pending" },
      { entity: "thread-1", from: "new", to: "known" },
    ],
    type: "event",
  },
  {
    anomalies: [],
    atMs: 116,
    direction: "server-to-client",
    kind: "response-result",
    payloadBytes: 92,
    refs: { request: "request-2", thread: "thread-1" },
    seq: 5,
    shape: [
      { path: "id", type: "number" },
      { path: "result.thread.id", type: "string" },
    ],
    transitions: [
      { entity: "request-2", from: "pending", to: "resolved" },
      { entity: "thread-1", from: "known", to: "started" },
    ],
    type: "event",
  },
  {
    anomalies: [],
    atMs: 163,
    direction: "client-to-server",
    kind: "client-request",
    method: "turn/start",
    methodKnown: true,
    payloadBytes: 222,
    refs: {
      request: "request-3",
      thread: "thread-1",
      turn: "turn-1",
    },
    seq: 6,
    shape: [
      { path: "id", type: "number" },
      { path: "method", type: "string" },
      { path: "params.threadId", type: "string" },
      { count: 1, path: "params.items[]", type: "array" },
    ],
    transitions: [
      { entity: "request-3", from: "new", to: "pending" },
      { entity: "turn-1", from: "new", to: "requested" },
    ],
    type: "event",
  },
  {
    anomalies: [],
    atMs: 201,
    direction: "server-to-client",
    kind: "response-result",
    payloadBytes: 75,
    refs: { request: "request-3", turn: "turn-1" },
    seq: 7,
    shape: [
      { path: "id", type: "number" },
      { path: "result.turn.id", type: "string" },
    ],
    transitions: [{ entity: "request-3", from: "pending", to: "resolved" }],
    type: "event",
  },
  {
    anomalies: [],
    atMs: 218,
    direction: "server-to-client",
    kind: "notification",
    method: "turn/started",
    methodKnown: true,
    payloadBytes: 104,
    refs: { thread: "thread-1", turn: "turn-1" },
    seq: 8,
    shape: [
      { path: "method", type: "string" },
      { path: "params.turn.id", type: "string" },
      { path: "params.turn.status", type: "string" },
    ],
    status: "inProgress",
    transitions: [{ entity: "turn-1", from: "requested", to: "started" }],
    type: "event",
  },
  {
    anomalies: [],
    atMs: 406,
    direction: "server-to-client",
    kind: "notification",
    method: "item/started",
    methodKnown: true,
    payloadBytes: 152,
    refs: { item: "item-1", thread: "thread-1", turn: "turn-1" },
    seq: 9,
    shape: [
      { path: "method", type: "string" },
      { path: "params.item.id", type: "string" },
      { path: "params.item.type", type: "string" },
    ],
    transitions: [{ entity: "item-1", from: "new", to: "started" }],
    type: "event",
  },
  {
    anomalies: [],
    atMs: 684,
    direction: "server-to-client",
    kind: "notification",
    method: "item/agentMessage/delta",
    methodKnown: true,
    payloadBytes: 318,
    refs: { item: "item-1", thread: "thread-1", turn: "turn-1" },
    seq: 10,
    shape: [
      { path: "method", type: "string" },
      { path: "params.itemId", type: "string" },
    ],
    transitions: [{ entity: "item-1", from: "started", to: "delta-observed" }],
    type: "event",
  },
  {
    anomalies: [],
    atMs: 932,
    direction: "server-to-client",
    kind: "notification",
    method: "item/completed",
    methodKnown: true,
    payloadBytes: 196,
    refs: { item: "item-1", thread: "thread-1", turn: "turn-1" },
    seq: 11,
    shape: [
      { path: "method", type: "string" },
      { path: "params.item.id", type: "string" },
      { path: "params.item.status", type: "string" },
    ],
    status: "completed",
    transitions: [
      { entity: "item-1", from: "delta-observed", to: "completed" },
    ],
    type: "event",
  },
  {
    anomalies: [],
    atMs: 1_126,
    direction: "client-to-server",
    kind: "client-request",
    method: "account/rateLimits/read",
    methodKnown: true,
    payloadBytes: 64,
    refs: { request: "request-4" },
    seq: 12,
    shape: [
      { path: "id", type: "number" },
      { path: "method", type: "string" },
    ],
    transitions: [{ entity: "request-4", from: "new", to: "pending" }],
    type: "event",
  },
  {
    anomalies: ["SERVER_OVERLOADED", "LONG_ACTIVE_TURN_SILENCE"],
    atMs: 5_418,
    direction: "server-to-client",
    errorCode: -32_001,
    kind: "response-error",
    payloadBytes: 118,
    refs: { request: "request-4" },
    seq: 13,
    shape: [
      { path: "id", type: "number" },
      { path: "error.code", type: "number" },
      { path: "error.message", type: "string" },
    ],
    transitions: [{ entity: "request-4", from: "pending", to: "errored" }],
    type: "event",
  },
  {
    anomalies: ["TURN_NOT_COMPLETED"],
    atMs: 5_612,
    direction: "internal",
    kind: "process",
    payloadBytes: 0,
    seq: 14,
    shape: [],
    status: "completed",
    transitions: [
      { entity: "turn-1", from: "started", to: "open-at-exit" },
      { entity: "connection", from: "initialized-seen", to: "closed" },
    ],
    type: "event",
  },
];

await mkdir(demoDirectory, { recursive: true });
await writeFile(
  tracePath,
  `${records.map((record) => JSON.stringify(record)).join("\n")}\n`,
  "utf8",
);
await Promise.all([
  rm(reportPath, { force: true }),
  rm(summaryPath, { force: true }),
]);
await renderReport({ outputPath: reportPath, tracePath });
const summary = JSON.parse(await readFile(summaryPath, "utf8"));
const anomalyCards = summary.anomalies
  .map((anomaly, index) => {
    const y = 435 + index * 78;
    const color =
      anomaly.severity === "error"
        ? "#ff8f9c"
        : anomaly.severity === "warning"
          ? "#ffd479"
          : "#78d5c5";
    return `<g transform="translate(76 ${y})">
  <rect width="1248" height="58" rx="12" fill="#151d31" stroke="#293653"/>
  <circle cx="28" cy="29" r="7" fill="${color}"/>
  <text x="52" y="25" class="code">${anomaly.code}</text>
  <text x="52" y="43" class="muted">${anomaly.severity} · first event #${anomaly.firstSeq}</text>
  <text x="1194" y="36" text-anchor="end" class="count">${anomaly.count}</text>
</g>`;
  })
  .join("\n");
const preview = `<svg xmlns="http://www.w3.org/2000/svg" width="1400" height="760" viewBox="0 0 1400 760" role="img" aria-labelledby="title desc">
<title id="title">Codex App Server Flight Report preview</title>
<desc id="desc">A value-free lifecycle report with fourteen events, three anomaly types, and one turn open at exit.</desc>
<defs>
  <linearGradient id="glow" x1="0" y1="0" x2="1" y2="1">
    <stop offset="0" stop-color="#172847"/>
    <stop offset="1" stop-color="#0b1020"/>
  </linearGradient>
  <style>
    text{font-family:Inter,ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif;fill:#eef3ff}
    .eyebrow{font-size:15px;font-weight:750;letter-spacing:2.4px;fill:#78d5c5}
    .title{font-size:50px;font-weight:780;letter-spacing:-1.4px}
    .lede{font-size:18px;fill:#9eabc4}
    .metric{font-size:32px;font-weight:760}
    .label{font-size:14px;fill:#9eabc4}
    .heading{font-size:24px;font-weight:740}
    .code{font:700 16px ui-monospace,SFMono-Regular,Consolas,monospace;fill:#eef3ff}
    .muted{font-size:13px;fill:#9eabc4}
    .count{font-size:22px;font-weight:760}
  </style>
</defs>
<rect width="1400" height="760" fill="#0b1020"/>
<rect width="1400" height="760" fill="url(#glow)" opacity=".55"/>
<g transform="translate(76 66)">
  <text class="eyebrow">VALUE-FREE PROTOCOL DIAGNOSTICS</text>
  <text y="68" class="title">Codex App Server Flight Report</text>
  <text y="108" class="lede">A local lifecycle view · Capture status: Complete</text>
</g>
<g transform="translate(76 220)">
  <g>
    <rect width="230" height="116" rx="16" fill="#151d31" stroke="#293653"/>
    <text x="22" y="34" class="label">EVENTS</text>
    <text x="22" y="82" class="metric">${summary.eventCount}</text>
  </g>
  <g transform="translate(250)">
    <rect width="230" height="116" rx="16" fill="#151d31" stroke="#293653"/>
    <text x="22" y="34" class="label">DURATION</text>
    <text x="22" y="82" class="metric">${summary.durationMs} ms</text>
  </g>
  <g transform="translate(500)">
    <rect width="230" height="116" rx="16" fill="#151d31" stroke="#293653"/>
    <text x="22" y="34" class="label">ANOMALY TYPES</text>
    <text x="22" y="82" class="metric">${summary.anomalies.length}</text>
  </g>
  <g transform="translate(750)">
    <rect width="230" height="116" rx="16" fill="#151d31" stroke="#293653"/>
    <text x="22" y="34" class="label">OPEN AT EXIT</text>
    <text x="22" y="82" class="metric">${summary.openAtExitCount}</text>
  </g>
  <g transform="translate(1000)">
    <rect width="248" height="116" rx="16" fill="#151d31" stroke="#293653"/>
    <text x="22" y="34" class="label">TRANSITIONS</text>
    <text x="22" y="82" class="metric">${summary.transitionCount}</text>
  </g>
</g>
<text x="76" y="400" class="heading">Anomalies</text>
${anomalyCards}
<g transform="translate(76 694)">
  <rect width="1248" height="2" rx="1" fill="#78d5c5"/>
  <text y="34" class="muted">No prompts · no commands · no paths · no tokens · no raw identifiers · no network requests</text>
</g>
</svg>
`;
await mkdir(dirname(previewPath), { recursive: true });
await writeFile(previewPath, preview, "utf8");

process.stdout.write(
  `${JSON.stringify({
    demo: "stalled-overloaded-turn",
    preview: "docs/assets/flight-recorder-report.svg",
    report: "demo/flight.report.html",
    summary: "demo/flight.summary.json",
    trace: "demo/flight.trace.jsonl",
  })}\n`,
);
