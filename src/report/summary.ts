import type {
  AnomalyCode,
  Direction,
  MessageKind,
} from "../protocol/trace-types.js";
import type { TraceFile } from "./trace-reader.js";

export type AnomalySeverity = "error" | "info" | "warning";

export interface AnomalySummary {
  readonly code: AnomalyCode;
  readonly count: number;
  readonly firstSeq: number;
  readonly severity: AnomalySeverity;
}

export interface MethodSummary {
  readonly count: number;
  readonly method: string;
}

export interface TraceSummary {
  readonly anomalies: readonly AnomalySummary[];
  readonly complete: boolean;
  readonly directions: Readonly<Record<Direction, number>>;
  readonly durationMs: number;
  readonly eventCount: number;
  readonly formatVersion: 1;
  readonly kinds: Readonly<Record<MessageKind, number>>;
  readonly methods: readonly MethodSummary[];
  readonly openAtExitCount: number;
  readonly payloadBytes: number;
  readonly toolVersion: string;
  readonly traceFormatVersion: 1;
  readonly transitionCount: number;
  readonly type: "summary";
}

const WARNING_ANOMALIES = new Set<AnomalyCode>([
  "ITEM_DELTA_BEFORE_START",
  "OBSERVATION_DROPPED_BACKPRESSURE",
  "OBSERVATION_SKIPPED_OVERSIZE",
  "SERVER_REQUEST_NOT_RESOLVED",
  "TURN_EVENT_WITHOUT_START",
  "UNRESOLVED_REQUEST_AT_EXIT",
  "UNKNOWN_ENVELOPE",
]);
const INFO_ANOMALIES = new Set<AnomalyCode>(["LONG_ACTIVE_TURN_SILENCE"]);

export function anomalySeverity(code: AnomalyCode): AnomalySeverity {
  return INFO_ANOMALIES.has(code)
    ? "info"
    : WARNING_ANOMALIES.has(code)
      ? "warning"
      : "error";
}

export function buildSummary(trace: TraceFile): TraceSummary {
  const directions: Record<Direction, number> = {
    "client-to-server": 0,
    internal: 0,
    "server-to-client": 0,
  };
  const kinds: Record<MessageKind, number> = {
    "client-request": 0,
    malformed: 0,
    notification: 0,
    process: 0,
    "response-error": 0,
    "response-result": 0,
    "server-request": 0,
    unknown: 0,
  };
  const methodCounts = new Map<string, number>();
  const anomalyCounts = new Map<
    AnomalyCode,
    { count: number; firstSeq: number }
  >();
  let payloadBytes = 0;
  let transitionCount = 0;
  let openAtExitCount = 0;

  for (const event of trace.events) {
    directions[event.direction] += 1;
    kinds[event.kind] += 1;
    payloadBytes += event.payloadBytes;
    if (event.method !== undefined) {
      methodCounts.set(event.method, (methodCounts.get(event.method) ?? 0) + 1);
    }
    for (const anomaly of event.anomalies) {
      const existing = anomalyCounts.get(anomaly);
      anomalyCounts.set(anomaly, {
        count: (existing?.count ?? 0) + 1,
        firstSeq: existing?.firstSeq ?? event.seq,
      });
    }
    for (const item of event.transitions ?? []) {
      transitionCount += 1;
      if (item.to === "open-at-exit" || item.to === "unresolved") {
        openAtExitCount += 1;
      }
    }
  }

  const severityRank: Record<AnomalySeverity, number> = {
    error: 0,
    warning: 1,
    info: 2,
  };
  const anomalies = [...anomalyCounts].map(
    ([code, { count, firstSeq }]): AnomalySummary => ({
      code,
      count,
      firstSeq,
      severity: anomalySeverity(code),
    }),
  );
  anomalies.sort(
    (left, right) =>
      severityRank[left.severity] - severityRank[right.severity] ||
      left.firstSeq - right.firstSeq ||
      left.code.localeCompare(right.code),
  );

  const methods = [...methodCounts].map(([method, count]): MethodSummary => ({
    count,
    method,
  }));
  methods.sort(
    (left, right) =>
      right.count - left.count || left.method.localeCompare(right.method),
  );

  return {
    anomalies,
    complete: trace.complete,
    directions,
    durationMs: trace.events.at(-1)?.atMs ?? 0,
    eventCount: trace.events.length,
    formatVersion: 1,
    kinds,
    methods,
    openAtExitCount,
    payloadBytes,
    toolVersion: trace.header.toolVersion,
    traceFormatVersion: trace.header.formatVersion,
    transitionCount,
    type: "summary",
  };
}
