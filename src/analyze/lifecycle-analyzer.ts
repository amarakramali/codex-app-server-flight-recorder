import type {
  AnomalyCode,
  Direction,
  TraceEvent,
  TraceTransition,
} from "../protocol/trace-types.js";

type ProtocolDirection = Exclude<Direction, "internal">;
type ConnectionState =
  "opened" | "initialize-seen" | "initialized-seen" | "closed";
type ServerRequestState = "answered" | "pending";
type ActiveItemState = "delta-observed" | "started";

export interface LifecycleAnalyzerOptions {
  readonly silenceThresholdMs?: number;
}

interface PendingRequest {
  readonly method?: string;
  readonly origin: ProtocolDirection;
}

function transition(
  transitions: TraceTransition[],
  entity: string | undefined,
  from: string,
  to: string,
): void {
  if (entity !== undefined && from !== to) {
    transitions.push({ entity, from, to });
  }
}

function addAnomaly(anomalies: Set<AnomalyCode>, anomaly: AnomalyCode): void {
  anomalies.add(anomaly);
}

function isRequest(event: TraceEvent): boolean {
  return event.kind === "client-request" || event.kind === "server-request";
}

function isResponse(event: TraceEvent): boolean {
  return event.kind === "response-error" || event.kind === "response-result";
}

function isItemDelta(method: string): boolean {
  return (
    method.startsWith("item/") &&
    (/\/delta$/u.test(method) ||
      /Delta$/u.test(method) ||
      /PartAdded$/u.test(method))
  );
}

export class LifecycleAnalyzer {
  #connectionState: ConnectionState = "opened";
  #initializeCount = 0;
  readonly #items = new Map<string, ActiveItemState>();
  readonly #pendingRequests = new Map<string, PendingRequest>();
  readonly #serverRequests = new Map<string, ServerRequestState>();
  readonly #threads = new Map<string, string>();
  readonly #turns = new Set<string>();
  readonly #silenceThresholdMs: number | undefined;
  #lastActiveTurnObservationAtMs: number | undefined;

  constructor(options: LifecycleAnalyzerOptions = {}) {
    if (
      options.silenceThresholdMs !== undefined &&
      (!Number.isSafeInteger(options.silenceThresholdMs) ||
        options.silenceThresholdMs < 1)
    ) {
      throw new RangeError(
        "silenceThresholdMs must be a positive safe integer",
      );
    }
    this.#silenceThresholdMs = options.silenceThresholdMs;
  }

  analyze(event: TraceEvent): TraceEvent {
    const anomalies = new Set(event.anomalies);
    const transitions: TraceTransition[] = [...(event.transitions ?? [])];

    if (
      this.#silenceThresholdMs !== undefined &&
      this.#turns.size > 0 &&
      this.#lastActiveTurnObservationAtMs !== undefined &&
      event.atMs - this.#lastActiveTurnObservationAtMs >=
        this.#silenceThresholdMs
    ) {
      addAnomaly(anomalies, "LONG_ACTIVE_TURN_SILENCE");
    }

    this.#analyzeConnection(event, anomalies, transitions);
    this.#analyzeRequests(event, anomalies, transitions);
    this.#analyzeThreads(event, transitions);
    this.#analyzeTurns(event, anomalies, transitions);
    this.#analyzeItems(event, anomalies, transitions);

    if (event.errorCode === -32_001) {
      addAnomaly(anomalies, "SERVER_OVERLOADED");
    }

    if (event.kind === "process") {
      this.#finalize(anomalies, transitions);
    }

    this.#lastActiveTurnObservationAtMs =
      this.#turns.size > 0 ? event.atMs : undefined;

    return {
      ...event,
      anomalies: [...anomalies],
      ...(transitions.length === 0 ? {} : { transitions }),
    };
  }

  #analyzeConnection(
    event: TraceEvent,
    anomalies: Set<AnomalyCode>,
    transitions: TraceTransition[],
  ): void {
    if (event.method === "initialize" && event.kind === "client-request") {
      this.#initializeCount += 1;
      if (this.#initializeCount > 1) {
        addAnomaly(anomalies, "REPEATED_INITIALIZE");
      } else {
        transition(
          transitions,
          "connection",
          this.#connectionState,
          "initialize-seen",
        );
        this.#connectionState = "initialize-seen";
      }
      return;
    }

    if (
      event.method === "initialized" &&
      event.kind === "notification" &&
      event.direction === "client-to-server"
    ) {
      transition(
        transitions,
        "connection",
        this.#connectionState,
        "initialized-seen",
      );
      this.#connectionState = "initialized-seen";
      return;
    }

    if (isRequest(event) && this.#connectionState !== "initialized-seen") {
      addAnomaly(anomalies, "PRE_INITIALIZE_TRAFFIC");
    }
  }

  #analyzeRequests(
    event: TraceEvent,
    anomalies: Set<AnomalyCode>,
    transitions: TraceTransition[],
  ): void {
    const request = event.refs?.request;
    if (isRequest(event) && request !== undefined) {
      if (this.#pendingRequests.has(request)) {
        addAnomaly(anomalies, "DUPLICATE_PENDING_REQUEST_ID");
        return;
      }

      this.#pendingRequests.set(request, {
        ...(event.method === undefined ? {} : { method: event.method }),
        origin: event.direction as ProtocolDirection,
      });
      transition(transitions, request, "new", "pending");
      if (event.kind === "server-request") {
        this.#serverRequests.set(request, "pending");
      }
      return;
    }

    if (isResponse(event)) {
      if (request === undefined) {
        addAnomaly(anomalies, "UNMATCHED_RESPONSE");
        return;
      }

      const pending = this.#pendingRequests.get(request);
      if (pending === undefined) {
        addAnomaly(anomalies, "UNMATCHED_RESPONSE");
        return;
      }

      this.#pendingRequests.delete(request);
      if (pending.origin === "server-to-client") {
        this.#serverRequests.set(request, "answered");
        transition(transitions, request, "pending", "answered");
      } else {
        transition(
          transitions,
          request,
          "pending",
          event.kind === "response-error" ? "errored" : "resolved",
        );
      }
      return;
    }

    if (
      event.method === "serverRequest/resolved" &&
      event.kind === "notification" &&
      request !== undefined
    ) {
      const state = this.#serverRequests.get(request);
      if (state !== undefined) {
        transition(transitions, request, state, "resolved");
        this.#serverRequests.delete(request);
        this.#pendingRequests.delete(request);
      }
    }
  }

  #analyzeThreads(event: TraceEvent, transitions: TraceTransition[]): void {
    if (event.kind !== "notification") {
      return;
    }

    const thread = event.refs?.thread;
    if (thread === undefined) {
      return;
    }

    const nextState = new Map<string, string>([
      ["thread/archived", "archived"],
      ["thread/closed", "closed"],
      ["thread/started", "started"],
      ["thread/unarchived", "unarchived"],
    ]).get(event.method ?? "");
    if (nextState === undefined) {
      return;
    }

    const current = this.#threads.get(thread) ?? "known";
    transition(transitions, thread, current, nextState);
    this.#threads.set(thread, nextState);
  }

  #analyzeTurns(
    event: TraceEvent,
    anomalies: Set<AnomalyCode>,
    transitions: TraceTransition[],
  ): void {
    if (event.kind !== "notification" || event.method === undefined) {
      return;
    }

    const turn = event.refs?.turn;
    if (event.method === "turn/started") {
      if (turn !== undefined && !this.#turns.has(turn)) {
        transition(transitions, turn, "requested", "started");
        this.#turns.add(turn);
      }
      return;
    }

    if (!event.method.startsWith("turn/")) {
      return;
    }

    if (turn === undefined || !this.#turns.has(turn)) {
      addAnomaly(anomalies, "TURN_EVENT_WITHOUT_START");
    }

    if (event.method === "turn/completed" && turn !== undefined) {
      const terminalState =
        event.status === "failed" || event.status === "interrupted"
          ? event.status
          : "completed";
      transition(
        transitions,
        turn,
        this.#turns.has(turn) ? "started" : "unknown",
        terminalState,
      );
      this.#turns.delete(turn);
    }
  }

  #analyzeItems(
    event: TraceEvent,
    anomalies: Set<AnomalyCode>,
    transitions: TraceTransition[],
  ): void {
    if (event.method === undefined) {
      return;
    }

    const item = event.refs?.item;
    if (event.method === "item/started" && event.kind === "notification") {
      if (item !== undefined) {
        transition(
          transitions,
          item,
          this.#items.get(item) ?? "known",
          "started",
        );
        this.#items.set(item, "started");
      }
      return;
    }

    if (isItemDelta(event.method) && event.kind === "notification") {
      const state = item === undefined ? undefined : this.#items.get(item);
      if (state === undefined) {
        addAnomaly(anomalies, "ITEM_DELTA_BEFORE_START");
        return;
      }
      if (state === "started" && item !== undefined) {
        transition(transitions, item, "started", "delta-observed");
        this.#items.set(item, "delta-observed");
      }
      return;
    }

    if (
      event.method === "item/completed" &&
      event.kind === "notification" &&
      item !== undefined
    ) {
      const state = this.#items.get(item) ?? "known";
      transition(transitions, item, state, "completed");
      this.#items.delete(item);
    }
  }

  #finalize(anomalies: Set<AnomalyCode>, transitions: TraceTransition[]): void {
    for (const [alias, request] of this.#pendingRequests) {
      addAnomaly(
        anomalies,
        request.origin === "server-to-client"
          ? "SERVER_REQUEST_UNANSWERED"
          : "UNRESOLVED_REQUEST_AT_EXIT",
      );
      transition(
        transitions,
        alias,
        "pending",
        request.origin === "server-to-client" ? "open-at-exit" : "unresolved",
      );
    }

    for (const [alias, state] of this.#serverRequests) {
      if (state === "answered") {
        addAnomaly(anomalies, "SERVER_REQUEST_NOT_RESOLVED");
        transition(transitions, alias, "answered", "open-at-exit");
      }
    }

    if (this.#turns.size > 0) {
      addAnomaly(anomalies, "TURN_NOT_COMPLETED");
      for (const turn of this.#turns) {
        transition(transitions, turn, "started", "open-at-exit");
      }
    }
    if (this.#items.size > 0) {
      addAnomaly(anomalies, "ITEM_NOT_COMPLETED");
      for (const [item, state] of this.#items) {
        transition(transitions, item, state, "open-at-exit");
      }
    }

    transition(transitions, "connection", this.#connectionState, "closed");
    this.#connectionState = "closed";
    this.#pendingRequests.clear();
    this.#serverRequests.clear();
    this.#threads.clear();
    this.#turns.clear();
    this.#items.clear();
  }
}
