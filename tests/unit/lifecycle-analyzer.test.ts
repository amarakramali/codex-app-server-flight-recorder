import { describe, expect, it } from "vitest";

import { LifecycleAnalyzer } from "../../src/analyze/lifecycle-analyzer.js";
import type {
  Direction,
  MessageKind,
  TraceEvent,
  TraceReferences,
} from "../../src/protocol/trace-types.js";

let sequence = 0;

function event(options: {
  anomalies?: TraceEvent["anomalies"];
  atMs?: number;
  direction?: Direction;
  errorCode?: number;
  kind?: MessageKind;
  method?: string;
  refs?: TraceReferences;
  status?: string;
}): TraceEvent {
  return {
    anomalies: options.anomalies ?? [],
    atMs: options.atMs ?? sequence,
    direction: options.direction ?? "server-to-client",
    kind: options.kind ?? "notification",
    payloadBytes: 1,
    seq: ++sequence,
    shape: [],
    type: "event",
    ...(options.errorCode === undefined
      ? {}
      : { errorCode: options.errorCode }),
    ...(options.method === undefined ? {} : { method: options.method }),
    ...(options.refs === undefined ? {} : { refs: options.refs }),
    ...(options.status === undefined ? {} : { status: options.status }),
  };
}

function initialize(analyzer: LifecycleAnalyzer): void {
  analyzer.analyze(
    event({
      direction: "client-to-server",
      kind: "client-request",
      method: "initialize",
      refs: { request: "request-init" },
    }),
  );
  analyzer.analyze(
    event({
      direction: "server-to-client",
      kind: "response-result",
      refs: { request: "request-init" },
    }),
  );
  analyzer.analyze(
    event({
      direction: "client-to-server",
      kind: "notification",
      method: "initialized",
    }),
  );
}

describe("LifecycleAnalyzer", () => {
  it("classifies configured silence only while a turn is active", () => {
    const analyzer = new LifecycleAnalyzer({ silenceThresholdMs: 100 });
    initialize(analyzer);

    const started = analyzer.analyze(
      event({
        atMs: 10,
        method: "turn/started",
        refs: { turn: "turn-1" },
      }),
    );
    const quietCompletion = analyzer.analyze(
      event({
        atMs: 110,
        method: "turn/completed",
        refs: { turn: "turn-1" },
      }),
    );
    const afterTurn = analyzer.analyze(
      event({ atMs: 1_000, method: "thread/started" }),
    );

    expect(started.anomalies).not.toContain("LONG_ACTIVE_TURN_SILENCE");
    expect(quietCompletion.anomalies).toContain("LONG_ACTIVE_TURN_SILENCE");
    expect(afterTurn.anomalies).not.toContain("LONG_ACTIVE_TURN_SILENCE");
  });

  it("enforces the one-time initialization handshake", () => {
    const analyzer = new LifecycleAnalyzer();
    const early = analyzer.analyze(
      event({
        direction: "client-to-server",
        kind: "client-request",
        method: "thread/list",
        refs: { request: "request-1" },
      }),
    );
    const first = analyzer.analyze(
      event({
        direction: "client-to-server",
        kind: "client-request",
        method: "initialize",
        refs: { request: "request-2" },
      }),
    );
    const repeated = analyzer.analyze(
      event({
        direction: "client-to-server",
        kind: "client-request",
        method: "initialize",
        refs: { request: "request-3" },
      }),
    );

    expect(early.anomalies).toContain("PRE_INITIALIZE_TRAFFIC");
    expect(first.transitions).toContainEqual({
      entity: "connection",
      from: "opened",
      to: "initialize-seen",
    });
    expect(repeated.anomalies).toContain("REPEATED_INITIALIZE");
  });

  it("correlates requests, rejects duplicate IDs, and spots unmatched responses", () => {
    const analyzer = new LifecycleAnalyzer();
    initialize(analyzer);
    const request = event({
      direction: "client-to-server",
      kind: "client-request",
      method: "thread/list",
      refs: { request: "request-1" },
    });

    const opened = analyzer.analyze(request);
    const duplicate = analyzer.analyze(request);
    const resolved = analyzer.analyze(
      event({
        direction: "server-to-client",
        kind: "response-result",
        refs: { request: "request-1" },
      }),
    );
    const unmatched = analyzer.analyze(
      event({
        direction: "server-to-client",
        kind: "response-error",
        refs: { request: "request-404" },
      }),
    );

    expect(opened.transitions).toContainEqual({
      entity: "request-1",
      from: "new",
      to: "pending",
    });
    expect(duplicate.anomalies).toContain("DUPLICATE_PENDING_REQUEST_ID");
    expect(resolved.transitions).toContainEqual({
      entity: "request-1",
      from: "pending",
      to: "resolved",
    });
    expect(unmatched.anomalies).toContain("UNMATCHED_RESPONSE");
  });

  it("tracks server requests through answer and resolution", () => {
    const analyzer = new LifecycleAnalyzer();
    initialize(analyzer);
    analyzer.analyze(
      event({
        kind: "server-request",
        method: "item/tool/requestUserInput",
        refs: { request: "request-1" },
      }),
    );
    const answered = analyzer.analyze(
      event({
        direction: "client-to-server",
        kind: "response-result",
        refs: { request: "request-1" },
      }),
    );
    const unresolvedExit = analyzer.analyze(
      event({ direction: "internal", kind: "process" }),
    );

    expect(answered.transitions).toContainEqual({
      entity: "request-1",
      from: "pending",
      to: "answered",
    });
    expect(unresolvedExit.anomalies).toContain("SERVER_REQUEST_NOT_RESOLVED");

    const resolvedAnalyzer = new LifecycleAnalyzer();
    initialize(resolvedAnalyzer);
    resolvedAnalyzer.analyze(
      event({
        kind: "server-request",
        method: "item/tool/requestUserInput",
        refs: { request: "request-2" },
      }),
    );
    resolvedAnalyzer.analyze(
      event({
        direction: "client-to-server",
        kind: "response-result",
        refs: { request: "request-2" },
      }),
    );
    const resolved = resolvedAnalyzer.analyze(
      event({
        kind: "notification",
        method: "serverRequest/resolved",
        refs: { request: "request-2" },
      }),
    );
    const cleanExit = resolvedAnalyzer.analyze(
      event({ direction: "internal", kind: "process" }),
    );

    expect(resolved.transitions).toContainEqual({
      entity: "request-2",
      from: "answered",
      to: "resolved",
    });
    expect(cleanExit.anomalies).not.toContain("SERVER_REQUEST_NOT_RESOLVED");
  });

  it("flags pending client and server requests at exit", () => {
    const analyzer = new LifecycleAnalyzer();
    initialize(analyzer);
    analyzer.analyze(
      event({
        direction: "client-to-server",
        kind: "client-request",
        method: "thread/list",
        refs: { request: "request-client" },
      }),
    );
    analyzer.analyze(
      event({
        kind: "server-request",
        method: "item/fileChange/requestApproval",
        refs: { request: "request-server" },
      }),
    );

    const exit = analyzer.analyze(
      event({ direction: "internal", kind: "process" }),
    );

    expect(exit.anomalies).toEqual(
      expect.arrayContaining([
        "UNRESOLVED_REQUEST_AT_EXIT",
        "SERVER_REQUEST_UNANSWERED",
      ]),
    );
  });

  it("tracks turn and item lifecycles and reports open states", () => {
    const analyzer = new LifecycleAnalyzer();
    initialize(analyzer);
    const earlyTurnEvent = analyzer.analyze(
      event({
        method: "turn/plan/updated",
        refs: { turn: "turn-early" },
      }),
    );
    const earlyItemDelta = analyzer.analyze(
      event({
        method: "item/agentMessage/delta",
        refs: { item: "item-early" },
      }),
    );
    const turnStarted = analyzer.analyze(
      event({ method: "turn/started", refs: { turn: "turn-1" } }),
    );
    const itemStarted = analyzer.analyze(
      event({ method: "item/started", refs: { item: "item-1" } }),
    );
    const itemDelta = analyzer.analyze(
      event({
        method: "item/commandExecution/outputDelta",
        refs: { item: "item-1" },
      }),
    );

    expect(earlyTurnEvent.anomalies).toContain("TURN_EVENT_WITHOUT_START");
    expect(earlyItemDelta.anomalies).toContain("ITEM_DELTA_BEFORE_START");
    expect(turnStarted.transitions).toContainEqual({
      entity: "turn-1",
      from: "requested",
      to: "started",
    });
    expect(itemStarted.transitions).toContainEqual({
      entity: "item-1",
      from: "known",
      to: "started",
    });
    expect(itemDelta.transitions).toContainEqual({
      entity: "item-1",
      from: "started",
      to: "delta-observed",
    });

    const exit = analyzer.analyze(
      event({ direction: "internal", kind: "process" }),
    );
    expect(exit.anomalies).toEqual(
      expect.arrayContaining(["TURN_NOT_COMPLETED", "ITEM_NOT_COMPLETED"]),
    );
    expect(exit.transitions).toContainEqual({
      entity: "connection",
      from: "initialized-seen",
      to: "closed",
    });
    expect(exit.transitions).toEqual(
      expect.arrayContaining([
        {
          entity: "turn-1",
          from: "started",
          to: "open-at-exit",
        },
        {
          entity: "item-1",
          from: "delta-observed",
          to: "open-at-exit",
        },
      ]),
    );
  });

  it("closes completed turns and items without exit anomalies", () => {
    const analyzer = new LifecycleAnalyzer();
    initialize(analyzer);
    analyzer.analyze(
      event({ method: "turn/started", refs: { turn: "turn-1" } }),
    );
    analyzer.analyze(
      event({ method: "item/started", refs: { item: "item-1" } }),
    );
    const itemCompleted = analyzer.analyze(
      event({ method: "item/completed", refs: { item: "item-1" } }),
    );
    const turnCompleted = analyzer.analyze(
      event({
        method: "turn/completed",
        refs: { turn: "turn-1" },
        status: "failed",
      }),
    );
    const exit = analyzer.analyze(
      event({ direction: "internal", kind: "process" }),
    );

    expect(itemCompleted.transitions).toContainEqual({
      entity: "item-1",
      from: "started",
      to: "completed",
    });
    expect(turnCompleted.transitions).toContainEqual({
      entity: "turn-1",
      from: "started",
      to: "failed",
    });
    expect(exit.anomalies).not.toEqual(
      expect.arrayContaining(["TURN_NOT_COMPLETED", "ITEM_NOT_COMPLETED"]),
    );
  });

  it("classifies the documented overload JSON-RPC code", () => {
    const analyzer = new LifecycleAnalyzer();
    const overloaded = analyzer.analyze(
      event({
        errorCode: -32_001,
        kind: "response-error",
        refs: { request: "request-unknown" },
      }),
    );

    expect(overloaded.anomalies).toEqual(
      expect.arrayContaining(["SERVER_OVERLOADED", "UNMATCHED_RESPONSE"]),
    );
  });

  it("records safe thread state transitions", () => {
    const analyzer = new LifecycleAnalyzer();
    const started = analyzer.analyze(
      event({ method: "thread/started", refs: { thread: "thread-1" } }),
    );
    const archived = analyzer.analyze(
      event({ method: "thread/archived", refs: { thread: "thread-1" } }),
    );
    const unarchived = analyzer.analyze(
      event({ method: "thread/unarchived", refs: { thread: "thread-1" } }),
    );
    const closed = analyzer.analyze(
      event({ method: "thread/closed", refs: { thread: "thread-1" } }),
    );

    expect(started.transitions).toContainEqual({
      entity: "thread-1",
      from: "known",
      to: "started",
    });
    expect(archived.transitions).toContainEqual({
      entity: "thread-1",
      from: "started",
      to: "archived",
    });
    expect(unarchived.transitions).toContainEqual({
      entity: "thread-1",
      from: "archived",
      to: "unarchived",
    });
    expect(closed.transitions).toContainEqual({
      entity: "thread-1",
      from: "unarchived",
      to: "closed",
    });
  });
});
