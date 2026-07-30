import { describe, expect, it } from "vitest";

import type { TraceEvent } from "../../src/protocol/trace-types.js";
import { renderHtml } from "../../src/report/html.js";
import { anomalySeverity, buildSummary } from "../../src/report/summary.js";
import type { TraceFile } from "../../src/report/trace-reader.js";

function traceWith(events: readonly TraceEvent[]): TraceFile {
  return {
    complete: true,
    events,
    header: {
      formatVersion: 1,
      privacyMode: "value-free",
      toolVersion: "0.1.0",
      transport: "stdio",
      type: "header",
    },
  };
}

describe("buildSummary", () => {
  it("classifies diagnostic pressure and silence severities", () => {
    expect(anomalySeverity("OBSERVATION_DROPPED_BACKPRESSURE")).toBe("warning");
    expect(anomalySeverity("LONG_ACTIVE_TURN_SILENCE")).toBe("info");
  });

  it("produces stable counts and prioritizes errors", () => {
    const trace = traceWith([
      {
        anomalies: ["UNKNOWN_ENVELOPE"],
        atMs: 4,
        direction: "client-to-server",
        kind: "unknown",
        payloadBytes: 10,
        seq: 1,
        shape: [],
        type: "event",
      },
      {
        anomalies: ["TURN_NOT_COMPLETED", "UNKNOWN_ENVELOPE"],
        atMs: 9,
        direction: "internal",
        kind: "process",
        payloadBytes: 0,
        seq: 2,
        shape: [],
        transitions: [
          {
            entity: "turn-1",
            from: "started",
            to: "open-at-exit",
          },
        ],
        type: "event",
      },
    ]);

    expect(buildSummary(trace)).toMatchObject({
      anomalies: [
        {
          code: "TURN_NOT_COMPLETED",
          count: 1,
          firstSeq: 2,
          severity: "error",
        },
        {
          code: "UNKNOWN_ENVELOPE",
          count: 2,
          firstSeq: 1,
          severity: "warning",
        },
      ],
      complete: true,
      durationMs: 9,
      eventCount: 2,
      openAtExitCount: 1,
      payloadBytes: 10,
      transitionCount: 1,
    });
  });
});

describe("renderHtml", () => {
  it("escapes every event value and emits no script or external dependency", () => {
    const unsafeMethod = "<script>SECRET_CANARY</script>";
    const trace = traceWith([
      {
        anomalies: [],
        atMs: 0,
        direction: "server-to-client",
        kind: "notification",
        method: unsafeMethod,
        payloadBytes: 1,
        seq: 1,
        shape: [],
        type: "event",
      },
    ]);
    const html = renderHtml(trace, buildSummary(trace));

    expect(html).toContain("&lt;script&gt;SECRET_CANARY&lt;/script&gt;");
    expect(html).not.toContain(unsafeMethod);
    expect(html).not.toMatch(/<script\b/iu);
    expect(html).not.toMatch(/\b(?:href|src)=/iu);
  });

  it("shows aggregate dropped-observation counts", () => {
    const trace = traceWith([
      {
        anomalies: ["OBSERVATION_DROPPED_BACKPRESSURE"],
        atMs: 3,
        direction: "client-to-server",
        droppedObservations: 7,
        kind: "unknown",
        payloadBytes: 70,
        seq: 1,
        shape: [],
        type: "event",
      },
    ]);

    expect(renderHtml(trace, buildSummary(trace))).toContain(
      "7 observations dropped",
    );
  });
});
