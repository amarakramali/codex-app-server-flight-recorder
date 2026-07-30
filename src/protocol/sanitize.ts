import { AliasRegistry } from "./aliases.js";
import {
  KNOWN_METHODS,
  SAFE_FIELD_NAMES,
  SAFE_STATUS_VALUES,
} from "./vocabulary.js";
import type {
  AnomalyCode,
  Direction,
  JsonValueType,
  MessageKind,
  ShapeEntry,
  TraceEvent,
  TraceReferences,
} from "./trace-types.js";

const MAX_SHAPE_ENTRIES = 256;
const MAX_REPORTED_COLLECTION_COUNT = 1_000;

type JsonObject = Record<string, unknown>;

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function valueType(value: unknown): JsonValueType {
  if (value === null) {
    return "null";
  }
  if (Array.isArray(value)) {
    return "array";
  }
  if (typeof value === "object") {
    return "object";
  }
  const primitiveType = typeof value;
  if (
    primitiveType === "boolean" ||
    primitiveType === "number" ||
    primitiveType === "string"
  ) {
    return primitiveType;
  }
  return "string";
}

function requestIdentity(
  origin: Exclude<Direction, "internal">,
  value: unknown,
): string | undefined {
  if (typeof value === "string") {
    return `${origin}:s:${value}`;
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return `${origin}:n:${value}`;
  }
  return undefined;
}

function getPath(object: JsonObject, path: readonly string[]): unknown {
  let current: unknown = object;
  for (const segment of path) {
    if (!isObject(current)) {
      return undefined;
    }
    current = current[segment];
  }
  return current;
}

function addReference(
  references: Record<string, string>,
  aliases: AliasRegistry,
  kind: "item" | "thread" | "turn",
  value: unknown,
): void {
  const alias = aliases.alias(kind, value);
  if (alias !== undefined) {
    references[kind] = alias;
  }
}

function extractReferences(
  object: JsonObject,
  aliases: AliasRegistry,
): TraceReferences | undefined {
  const references: Record<string, string> = {};

  for (const path of [
    ["params", "threadId"],
    ["params", "thread", "id"],
    ["result", "thread", "id"],
  ] as const) {
    addReference(references, aliases, "thread", getPath(object, path));
  }

  for (const path of [
    ["params", "turnId"],
    ["params", "turn", "id"],
    ["result", "turn", "id"],
  ] as const) {
    addReference(references, aliases, "turn", getPath(object, path));
  }

  for (const path of [
    ["params", "itemId"],
    ["params", "item", "id"],
    ["result", "item", "id"],
  ] as const) {
    addReference(references, aliases, "item", getPath(object, path));
  }

  return Object.keys(references).length === 0 ? undefined : references;
}

function collectShape(
  value: unknown,
  path: string,
  output: ShapeEntry[],
  remainingNodes: { count: number },
): void {
  if (output.length >= MAX_SHAPE_ENTRIES || remainingNodes.count <= 0) {
    return;
  }
  remainingNodes.count -= 1;

  const type = valueType(value);
  if (Array.isArray(value)) {
    output.push({
      count: Math.min(value.length, MAX_REPORTED_COLLECTION_COUNT),
      path,
      type,
    });
    for (const item of value) {
      collectShape(item, `${path}[]`, output, remainingNodes);
      if (remainingNodes.count <= 0) {
        break;
      }
    }
    return;
  }

  output.push({ path, type });
  if (!isObject(value)) {
    return;
  }

  let dynamicKeys = 0;
  const dynamicTypes = new Set<JsonValueType>();
  for (const [key, child] of Object.entries(value)) {
    if (SAFE_FIELD_NAMES.has(key)) {
      collectShape(
        child,
        path.length === 0 ? key : `${path}.${key}`,
        output,
        remainingNodes,
      );
    } else {
      dynamicKeys += 1;
      dynamicTypes.add(valueType(child));
    }
  }

  if (dynamicKeys > 0 && output.length < MAX_SHAPE_ENTRIES) {
    for (const dynamicType of [...dynamicTypes].sort()) {
      output.push({
        count: Math.min(dynamicKeys, MAX_REPORTED_COLLECTION_COUNT),
        path: path.length === 0 ? "<dynamic-key>" : `${path}.<dynamic-key>`,
        type: dynamicType,
      });
    }
  }
}

function classify(
  object: JsonObject,
  direction: Direction,
): {
  anomalies: AnomalyCode[];
  kind: MessageKind;
} {
  if (typeof object.method === "string") {
    if (object.id === undefined) {
      return { anomalies: [], kind: "notification" };
    }
    return {
      anomalies: [],
      kind:
        direction === "client-to-server" ? "client-request" : "server-request",
    };
  }

  if (object.id !== undefined && object.error !== undefined) {
    return { anomalies: [], kind: "response-error" };
  }

  if (object.id !== undefined && object.result !== undefined) {
    return { anomalies: [], kind: "response-result" };
  }

  return { anomalies: ["UNKNOWN_ENVELOPE"], kind: "unknown" };
}

export interface SanitizeLineInput {
  readonly atMs: number;
  readonly direction: Exclude<Direction, "internal">;
  readonly line: Buffer;
  readonly payloadBytes: number;
}

export interface SkippedLineInput {
  readonly atMs: number;
  readonly direction: Exclude<Direction, "internal">;
  readonly payloadBytes: number;
}

export interface DroppedObservationInput extends SkippedLineInput {
  readonly observations: number;
}

export class TraceSanitizer {
  readonly #aliases = new AliasRegistry();
  #sequence = 0;

  sanitizeLine(input: SanitizeLineInput): TraceEvent {
    const base = {
      atMs: Math.max(0, Math.round(input.atMs)),
      direction: input.direction,
      payloadBytes: input.payloadBytes,
      seq: ++this.#sequence,
      type: "event" as const,
    };

    let parsed: unknown;
    try {
      parsed = JSON.parse(input.line.toString("utf8"));
    } catch {
      return {
        ...base,
        anomalies: ["MALFORMED_JSON"],
        kind: "malformed",
        shape: [],
      };
    }

    if (!isObject(parsed)) {
      return {
        ...base,
        anomalies: ["UNKNOWN_ENVELOPE"],
        kind: "unknown",
        shape: [{ path: "", type: valueType(parsed) }],
      };
    }

    const { anomalies, kind } = classify(parsed, input.direction);
    const shape: ShapeEntry[] = [];
    collectShape(parsed, "", shape, { count: 1_024 });

    const methodValue =
      typeof parsed.method === "string" ? parsed.method : undefined;
    const methodKnown =
      methodValue === undefined ? undefined : KNOWN_METHODS.has(methodValue);
    const method =
      methodValue === undefined
        ? undefined
        : methodKnown
          ? methodValue
          : this.#aliases.alias("method", methodValue);

    const requestOrigin =
      kind === "client-request" || kind === "server-request"
        ? input.direction
        : input.direction === "client-to-server"
          ? "server-to-client"
          : "client-to-server";
    const request = this.#aliases.alias(
      "request",
      requestIdentity(requestOrigin, parsed.id),
    );
    const resolvedServerRequest =
      methodValue === "serverRequest/resolved"
        ? this.#aliases.alias(
            "request",
            requestIdentity(
              "server-to-client",
              getPath(parsed, ["params", "requestId"]),
            ),
          )
        : undefined;
    const extractedReferences = extractReferences(parsed, this.#aliases);
    const refs: Record<string, string> = {
      ...(extractedReferences ?? {}),
    };
    if (resolvedServerRequest !== undefined) {
      refs.request = resolvedServerRequest;
    } else if (request !== undefined) {
      refs.request = request;
    }

    const errorCode = isObject(parsed.error) ? parsed.error.code : undefined;
    const statusCandidates = [
      getPath(parsed, ["params", "status"]),
      getPath(parsed, ["params", "turn", "status"]),
      getPath(parsed, ["params", "item", "status"]),
      getPath(parsed, ["result", "status"]),
      getPath(parsed, ["result", "turn", "status"]),
      getPath(parsed, ["result", "item", "status"]),
    ];
    const status = statusCandidates.find(
      (candidate): candidate is string =>
        typeof candidate === "string" && SAFE_STATUS_VALUES.has(candidate),
    );

    return {
      ...base,
      anomalies,
      kind,
      shape,
      ...(method === undefined ? {} : { method }),
      ...(methodKnown === undefined ? {} : { methodKnown }),
      ...(Object.keys(refs).length === 0 ? {} : { refs }),
      ...(typeof errorCode === "number" && Number.isFinite(errorCode)
        ? { errorCode }
        : {}),
      ...(status === undefined ? {} : { status }),
    };
  }

  skippedOversize(input: SkippedLineInput): TraceEvent {
    return {
      anomalies: ["OBSERVATION_SKIPPED_OVERSIZE"],
      atMs: Math.max(0, Math.round(input.atMs)),
      direction: input.direction,
      kind: "unknown",
      payloadBytes: input.payloadBytes,
      seq: ++this.#sequence,
      shape: [],
      type: "event",
    };
  }

  droppedBackpressure(input: DroppedObservationInput): TraceEvent {
    return {
      anomalies: ["OBSERVATION_DROPPED_BACKPRESSURE"],
      atMs: Math.max(0, Math.round(input.atMs)),
      direction: input.direction,
      droppedObservations: input.observations,
      kind: "unknown",
      payloadBytes: input.payloadBytes,
      seq: ++this.#sequence,
      shape: [],
      type: "event",
    };
  }

  childExit(atMs: number, exitCode: number): TraceEvent {
    return {
      anomalies: exitCode === 0 ? [] : ["CHILD_EXIT_NONZERO"],
      atMs: Math.max(0, Math.round(atMs)),
      direction: "internal",
      kind: "process",
      payloadBytes: 0,
      seq: ++this.#sequence,
      shape: [],
      status: exitCode === 0 ? "completed" : "failed",
      type: "event",
    };
  }
}
