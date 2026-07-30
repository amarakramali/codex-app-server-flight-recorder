export type Direction = "client-to-server" | "server-to-client" | "internal";

export type JsonValueType =
  "array" | "boolean" | "null" | "number" | "object" | "string";

export type MessageKind =
  | "client-request"
  | "malformed"
  | "notification"
  | "process"
  | "response-error"
  | "response-result"
  | "server-request"
  | "unknown";

export type AnomalyCode =
  | "CHILD_EXIT_NONZERO"
  | "MALFORMED_JSON"
  | "OBSERVATION_SKIPPED_OVERSIZE"
  | "UNKNOWN_ENVELOPE";

export interface TraceHeader {
  readonly formatVersion: 1;
  readonly privacyMode: "value-free";
  readonly toolVersion: string;
  readonly transport: "stdio";
  readonly type: "header";
}

export interface ShapeEntry {
  readonly count?: number;
  readonly path: string;
  readonly type: JsonValueType;
}

export interface TraceReferences {
  readonly item?: string;
  readonly request?: string;
  readonly thread?: string;
  readonly turn?: string;
}

export interface TraceEvent {
  readonly anomalies: readonly AnomalyCode[];
  readonly atMs: number;
  readonly direction: Direction;
  readonly errorCode?: number;
  readonly kind: MessageKind;
  readonly method?: string;
  readonly methodKnown?: boolean;
  readonly payloadBytes: number;
  readonly refs?: TraceReferences;
  readonly seq: number;
  readonly shape: readonly ShapeEntry[];
  readonly status?: string;
  readonly type: "event";
}

export type TraceRecord = TraceEvent | TraceHeader;
