import { describe, expect, it } from "vitest";

import { TraceSanitizer } from "../../src/protocol/sanitize.js";

describe("TraceSanitizer", () => {
  it("keeps lifecycle structure while removing payload values and raw IDs", () => {
    const sanitizer = new TraceSanitizer();
    const canaries = [
      "SECRET_PROMPT_CANARY",
      "SECRET_COMMAND_CANARY",
      "SECRET_CWD_CANARY",
      "SECRET_DYNAMIC_KEY_CANARY",
      "thread-raw-837264",
      "turn-raw-947123",
    ];
    const line = Buffer.from(
      JSON.stringify({
        id: 82,
        method: "turn/start",
        params: {
          cwd: canaries[2],
          input: canaries[0],
          threadId: canaries[4],
          turn: {
            id: canaries[5],
            status: "inProgress",
          },
          [canaries[3] as string]: canaries[1],
        },
      }),
    );

    const event = sanitizer.sanitizeLine({
      atMs: 4.7,
      direction: "client-to-server",
      line,
      payloadBytes: line.length,
    });
    const serialized = JSON.stringify(event);

    expect(event).toMatchObject({
      atMs: 5,
      direction: "client-to-server",
      kind: "client-request",
      method: "turn/start",
      methodKnown: true,
      refs: {
        request: "request-1",
        thread: "thread-1",
        turn: "turn-1",
      },
      seq: 1,
      status: "inProgress",
    });
    expect(event.shape).toContainEqual({
      count: 3,
      path: "params.<dynamic-key>",
      type: "string",
    });
    for (const canary of canaries) {
      expect(serialized).not.toContain(canary);
    }
    expect(serialized).not.toContain('"id":82');
  });

  it("aliases unknown methods instead of storing them", () => {
    const sanitizer = new TraceSanitizer();
    const method = "private/SECRET_METHOD_CANARY";
    const line = Buffer.from(JSON.stringify({ method }));
    const event = sanitizer.sanitizeLine({
      atMs: 0,
      direction: "server-to-client",
      line,
      payloadBytes: line.length,
    });

    expect(event.method).toBe("unknown-method-1");
    expect(event.methodKnown).toBe(false);
    expect(JSON.stringify(event)).not.toContain(method);
  });

  it("correlates response IDs with the opposite request direction", () => {
    const sanitizer = new TraceSanitizer();
    const requestLine = Buffer.from(
      JSON.stringify({ id: "raw-request-id", method: "thread/list" }),
    );
    const responseLine = Buffer.from(
      JSON.stringify({ id: "raw-request-id", result: {} }),
    );

    const request = sanitizer.sanitizeLine({
      atMs: 0,
      direction: "client-to-server",
      line: requestLine,
      payloadBytes: requestLine.length,
    });
    const response = sanitizer.sanitizeLine({
      atMs: 1,
      direction: "server-to-client",
      line: responseLine,
      payloadBytes: responseLine.length,
    });

    expect(request.refs?.request).toBe("request-1");
    expect(response.refs?.request).toBe("request-1");
    expect(JSON.stringify([request, response])).not.toContain("raw-request-id");
  });

  it("aliases serverRequest/resolved requestId references", () => {
    const sanitizer = new TraceSanitizer();
    const rawRequestId = "SECRET_SERVER_REQUEST_ID_CANARY";
    const requestLine = Buffer.from(
      JSON.stringify({
        id: rawRequestId,
        method: "item/tool/requestUserInput",
      }),
    );
    const resolvedLine = Buffer.from(
      JSON.stringify({
        method: "serverRequest/resolved",
        params: { requestId: rawRequestId },
      }),
    );

    const request = sanitizer.sanitizeLine({
      atMs: 0,
      direction: "server-to-client",
      line: requestLine,
      payloadBytes: requestLine.length,
    });
    const resolved = sanitizer.sanitizeLine({
      atMs: 1,
      direction: "server-to-client",
      line: resolvedLine,
      payloadBytes: resolvedLine.length,
    });

    expect(request.refs?.request).toBe("request-1");
    expect(resolved.refs?.request).toBe("request-1");
    expect(JSON.stringify([request, resolved])).not.toContain(rawRequestId);
  });

  it("never copies malformed input into the trace event", () => {
    const sanitizer = new TraceSanitizer();
    const canary = "MALFORMED_SECRET_CANARY";
    const event = sanitizer.sanitizeLine({
      atMs: 0,
      direction: "client-to-server",
      line: Buffer.from(`{${canary}`),
      payloadBytes: canary.length + 1,
    });

    expect(event).toMatchObject({
      anomalies: ["MALFORMED_JSON"],
      kind: "malformed",
      shape: [],
    });
    expect(JSON.stringify(event)).not.toContain(canary);
  });

  it("emits only aggregate metadata for backpressure drops", () => {
    const sanitizer = new TraceSanitizer();
    expect(
      sanitizer.droppedBackpressure({
        atMs: 12,
        direction: "client-to-server",
        observations: 7,
        payloadBytes: 700,
      }),
    ).toMatchObject({
      anomalies: ["OBSERVATION_DROPPED_BACKPRESSURE"],
      atMs: 12,
      direction: "client-to-server",
      droppedObservations: 7,
      payloadBytes: 700,
      shape: [],
    });
  });
});
