import { createReadStream } from "node:fs";
import { createInterface } from "node:readline";

import {
  KNOWN_METHODS,
  SAFE_FIELD_NAMES,
  SAFE_STATUS_VALUES,
} from "../protocol/vocabulary.js";
import type {
  AnomalyCode,
  Direction,
  JsonValueType,
  MessageKind,
  ShapeEntry,
  TraceEvent,
  TraceHeader,
  TraceReferences,
  TraceTransition,
} from "../protocol/trace-types.js";

const ANOMALY_CODES = new Set<AnomalyCode>([
  "CHILD_EXIT_NONZERO",
  "DUPLICATE_PENDING_REQUEST_ID",
  "ITEM_DELTA_BEFORE_START",
  "ITEM_NOT_COMPLETED",
  "LONG_ACTIVE_TURN_SILENCE",
  "MALFORMED_JSON",
  "OBSERVATION_DROPPED_BACKPRESSURE",
  "OBSERVATION_SKIPPED_OVERSIZE",
  "PRE_INITIALIZE_TRAFFIC",
  "REPEATED_INITIALIZE",
  "SERVER_OVERLOADED",
  "SERVER_REQUEST_NOT_RESOLVED",
  "SERVER_REQUEST_UNANSWERED",
  "TURN_EVENT_WITHOUT_START",
  "TURN_NOT_COMPLETED",
  "UNMATCHED_RESPONSE",
  "UNRESOLVED_REQUEST_AT_EXIT",
  "UNKNOWN_ENVELOPE",
]);
const DIRECTIONS = new Set<Direction>([
  "client-to-server",
  "internal",
  "server-to-client",
]);
const JSON_VALUE_TYPES = new Set<JsonValueType>([
  "array",
  "boolean",
  "null",
  "number",
  "object",
  "string",
]);
const MESSAGE_KINDS = new Set<MessageKind>([
  "client-request",
  "malformed",
  "notification",
  "process",
  "response-error",
  "response-result",
  "server-request",
  "unknown",
]);
const TRANSITION_STATES = new Set([
  "answered",
  "archived",
  "closed",
  "completed",
  "delta-observed",
  "errored",
  "failed",
  "initialize-seen",
  "initialized-seen",
  "interrupted",
  "known",
  "new",
  "open-at-exit",
  "opened",
  "pending",
  "requested",
  "resolved",
  "started",
  "unarchived",
  "unresolved",
]);

type JsonObject = Record<string, unknown>;

export interface TraceFile {
  readonly complete: boolean;
  readonly events: readonly TraceEvent[];
  readonly header: TraceHeader;
}

export class TraceFormatError extends Error {
  readonly exitCode = 65;
  readonly safeMessage: string;

  constructor(safeMessage = "The input is not a valid sanitized trace.") {
    super(safeMessage);
    this.name = "TraceFormatError";
    this.safeMessage = safeMessage;
  }
}

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasExactKeys(
  object: JsonObject,
  required: readonly string[],
  optional: readonly string[] = [],
): boolean {
  const keys = Object.keys(object);
  const allowed = new Set([...required, ...optional]);
  return (
    required.every((key) => Object.hasOwn(object, key)) &&
    keys.every((key) => allowed.has(key))
  );
}

function isNonNegativeSafeInteger(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}

function isSafeToolVersion(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]{1,32})?$/u.test(value)
  );
}

function isSafeAlias(value: unknown, kind: keyof TraceReferences): boolean {
  return (
    typeof value === "string" &&
    value.length <= 64 &&
    new RegExp(`^${kind}-(?:[1-9]\\d*|overflow)$`, "u").test(value)
  );
}

function isSafeMethod(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length <= 64 &&
    (KNOWN_METHODS.has(value) ||
      /^unknown-method-(?:[1-9]\d*|overflow)$/u.test(value))
  );
}

function isSafePath(path: unknown): path is string {
  if (path === "") {
    return true;
  }
  if (typeof path !== "string" || path.length > 512) {
    return false;
  }
  return path.split(".").every((segment) => {
    const base = segment.replace(/(?:\[\])+$/u, "");
    return base === "<dynamic-key>" || SAFE_FIELD_NAMES.has(base);
  });
}

function parseHeader(value: unknown): TraceHeader | undefined {
  if (
    !isObject(value) ||
    !hasExactKeys(value, [
      "formatVersion",
      "privacyMode",
      "toolVersion",
      "transport",
      "type",
    ]) ||
    value.type !== "header" ||
    value.formatVersion !== 1 ||
    value.privacyMode !== "value-free" ||
    value.transport !== "stdio" ||
    !isSafeToolVersion(value.toolVersion)
  ) {
    return undefined;
  }
  return value as unknown as TraceHeader;
}

function parseReferences(value: unknown): TraceReferences | undefined {
  if (!isObject(value)) {
    return undefined;
  }
  const keys = Object.keys(value);
  if (
    keys.length === 0 ||
    !keys.every(
      (key): key is keyof TraceReferences =>
        (key === "item" ||
          key === "request" ||
          key === "thread" ||
          key === "turn") &&
        isSafeAlias(value[key], key),
    )
  ) {
    return undefined;
  }
  return value as TraceReferences;
}

function parseShape(value: unknown): readonly ShapeEntry[] | undefined {
  if (!Array.isArray(value) || value.length > 256) {
    return undefined;
  }
  const output: ShapeEntry[] = [];
  for (const entry of value) {
    if (
      !isObject(entry) ||
      !hasExactKeys(entry, ["path", "type"], ["count"]) ||
      !isSafePath(entry.path) ||
      typeof entry.type !== "string" ||
      !JSON_VALUE_TYPES.has(entry.type as JsonValueType) ||
      (entry.count !== undefined &&
        (!isNonNegativeSafeInteger(entry.count) || entry.count > 1_000))
    ) {
      return undefined;
    }
    output.push(entry as unknown as ShapeEntry);
  }
  return output;
}

function isSafeTransitionEntity(value: unknown): value is string {
  return (
    value === "connection" ||
    (typeof value === "string" &&
      value.length <= 64 &&
      /^(?:item|request|thread|turn)-(?:[1-9]\d*|overflow)$/u.test(value))
  );
}

function parseTransitions(
  value: unknown,
): readonly TraceTransition[] | undefined {
  if (!Array.isArray(value) || value.length === 0 || value.length > 1_024) {
    return undefined;
  }
  const output: TraceTransition[] = [];
  for (const entry of value) {
    if (
      !isObject(entry) ||
      !hasExactKeys(entry, ["entity", "from", "to"]) ||
      !isSafeTransitionEntity(entry.entity) ||
      typeof entry.from !== "string" ||
      !TRANSITION_STATES.has(entry.from) ||
      typeof entry.to !== "string" ||
      !TRANSITION_STATES.has(entry.to)
    ) {
      return undefined;
    }
    output.push(entry as unknown as TraceTransition);
  }
  return output;
}

function parseAnomalies(value: unknown): readonly AnomalyCode[] | undefined {
  if (
    !Array.isArray(value) ||
    !value.every(
      (entry): entry is AnomalyCode =>
        typeof entry === "string" && ANOMALY_CODES.has(entry as AnomalyCode),
    ) ||
    new Set(value).size !== value.length
  ) {
    return undefined;
  }
  return value;
}

function parseEvent(value: unknown): TraceEvent | undefined {
  if (
    !isObject(value) ||
    !hasExactKeys(
      value,
      [
        "anomalies",
        "atMs",
        "direction",
        "kind",
        "payloadBytes",
        "seq",
        "shape",
        "type",
      ],
      [
        "droppedObservations",
        "errorCode",
        "method",
        "methodKnown",
        "refs",
        "status",
        "transitions",
      ],
    ) ||
    value.type !== "event" ||
    !isNonNegativeSafeInteger(value.seq) ||
    !isNonNegativeSafeInteger(value.atMs) ||
    !isNonNegativeSafeInteger(value.payloadBytes) ||
    typeof value.direction !== "string" ||
    !DIRECTIONS.has(value.direction as Direction) ||
    typeof value.kind !== "string" ||
    !MESSAGE_KINDS.has(value.kind as MessageKind)
  ) {
    return undefined;
  }

  const anomalies = parseAnomalies(value.anomalies);
  const shape = parseShape(value.shape);
  const refs =
    value.refs === undefined ? undefined : parseReferences(value.refs);
  const transitions =
    value.transitions === undefined
      ? undefined
      : parseTransitions(value.transitions);
  if (
    anomalies === undefined ||
    shape === undefined ||
    (value.refs !== undefined && refs === undefined) ||
    (value.transitions !== undefined && transitions === undefined) ||
    (value.method !== undefined && !isSafeMethod(value.method)) ||
    (value.methodKnown !== undefined &&
      typeof value.methodKnown !== "boolean") ||
    (value.methodKnown === true &&
      (typeof value.method !== "string" || !KNOWN_METHODS.has(value.method))) ||
    (value.methodKnown === false &&
      (typeof value.method !== "string" ||
        !/^unknown-method-(?:[1-9]\d*|overflow)$/u.test(value.method))) ||
    (value.errorCode !== undefined && !Number.isSafeInteger(value.errorCode)) ||
    (value.droppedObservations !== undefined &&
      (!isNonNegativeSafeInteger(value.droppedObservations) ||
        value.droppedObservations === 0)) ||
    anomalies.includes("OBSERVATION_DROPPED_BACKPRESSURE") !==
      (value.droppedObservations !== undefined) ||
    (value.status !== undefined &&
      (typeof value.status !== "string" ||
        !SAFE_STATUS_VALUES.has(value.status))) ||
    (value.direction === "internal" && value.kind !== "process") ||
    (value.kind === "process" && value.direction !== "internal")
  ) {
    return undefined;
  }

  return value as unknown as TraceEvent;
}

function parseJson(line: string): unknown {
  return JSON.parse(line) as unknown;
}

export async function readTrace(path: string): Promise<TraceFile> {
  const stream = createReadStream(path);
  let lastByte: number | undefined;
  stream.on("data", (chunk: Buffer | string) => {
    const buffer = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
    lastByte = buffer.at(-1);
  });
  const lines = createInterface({
    crlfDelay: Number.POSITIVE_INFINITY,
    input: stream,
  });

  let header: TraceHeader | undefined;
  const events: TraceEvent[] = [];
  let pendingLine: string | undefined;
  let lineNumber = 0;
  let previousAtMs = 0;
  let processSeen = false;
  let finalLineInvalid = false;

  const processLine = (line: string, currentLine: number): void => {
    let parsed: unknown;
    try {
      parsed = parseJson(line);
    } catch {
      throw new TraceFormatError(
        `The sanitized trace is invalid at line ${currentLine}.`,
      );
    }

    if (header === undefined) {
      header = parseHeader(parsed);
      if (header === undefined) {
        throw new TraceFormatError(
          "The sanitized trace header is missing or unsupported.",
        );
      }
      return;
    }

    const event = parseEvent(parsed);
    if (
      event === undefined ||
      event.seq !== events.length + 1 ||
      event.atMs < previousAtMs ||
      processSeen
    ) {
      throw new TraceFormatError(
        `The sanitized trace is invalid at line ${currentLine}.`,
      );
    }
    previousAtMs = event.atMs;
    processSeen = event.kind === "process";
    events.push(event);
  };

  try {
    for await (const line of lines) {
      lineNumber += 1;
      if (pendingLine !== undefined) {
        processLine(pendingLine, lineNumber - 1);
      }
      pendingLine = line;
    }
  } catch (error) {
    if (error instanceof TraceFormatError) {
      throw error;
    }
    throw new TraceFormatError("The sanitized trace could not be read.");
  }

  if (pendingLine !== undefined) {
    try {
      processLine(pendingLine, lineNumber);
    } catch (error) {
      if (error instanceof SyntaxError) {
        finalLineInvalid = true;
      } else if (error instanceof TraceFormatError && header !== undefined) {
        try {
          parseJson(pendingLine);
          throw error;
        } catch (parseError) {
          if (parseError instanceof SyntaxError) {
            finalLineInvalid = true;
          } else {
            throw error;
          }
        }
      } else {
        throw error;
      }
    }
  }

  if (header === undefined) {
    throw new TraceFormatError(
      "The sanitized trace header is missing or unsupported.",
    );
  }

  return {
    complete: !finalLineInvalid && lastByte === 0x0a && processSeen,
    events,
    header,
  };
}
