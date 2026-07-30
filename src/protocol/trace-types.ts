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
  | "DUPLICATE_PENDING_REQUEST_ID"
  | "ITEM_DELTA_BEFORE_START"
  | "ITEM_NOT_COMPLETED"
  | "LONG_ACTIVE_TURN_SILENCE"
  | "MALFORMED_JSON"
  | "OBSERVATION_DROPPED_BACKPRESSURE"
  | "OBSERVATION_SKIPPED_OVERSIZE"
  | "PRE_INITIALIZE_TRAFFIC"
  | "REPEATED_INITIALIZE"
  | "SERVER_OVERLOADED"
  | "SERVER_REQUEST_NOT_RESOLVED"
  | "SERVER_REQUEST_UNANSWERED"
  | "TURN_EVENT_WITHOUT_START"
  | "TURN_NOT_COMPLETED"
  | "UNMATCHED_RESPONSE"
  | "UNRESOLVED_REQUEST_AT_EXIT"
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

export interface TraceTransition {
  readonly entity: string;
  readonly from: string;
  readonly to: string;
}

export interface TraceEvent {
  readonly anomalies: readonly AnomalyCode[];
  readonly atMs: number;
  readonly direction: Direction;
  readonly droppedObservations?: number;
  readonly errorCode?: number;
  readonly kind: MessageKind;
  readonly method?: string;
  readonly methodKnown?: boolean;
  readonly payloadBytes: number;
  readonly refs?: TraceReferences;
  readonly seq: number;
  readonly shape: readonly ShapeEntry[];
  readonly status?: string;
  readonly transitions?: readonly TraceTransition[];
  readonly type: "event";
}

export type TraceRecord = TraceEvent | TraceHeader;
