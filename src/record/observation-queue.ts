import { setImmediate as waitForImmediate } from "node:timers/promises";

import type { Direction } from "../protocol/trace-types.js";

type ProtocolDirection = Exclude<Direction, "internal">;

export interface QueuedObservation {
  readonly atMs: number;
  readonly direction: ProtocolDirection;
  readonly payloadBytes: number;
}

export interface DroppedObservationBatch {
  readonly atMs: number;
  readonly direction: ProtocolDirection;
  readonly observations: number;
  readonly payloadBytes: number;
}

export interface ObservationQueueOptions<T extends QueuedObservation> {
  readonly maxPendingObservations: number;
  readonly onDropped: (batch: DroppedObservationBatch) => Promise<void>;
  readonly process: (observation: T) => Promise<void>;
}

interface MutableDroppedBatch {
  atMs: number;
  observations: number;
  payloadBytes: number;
}

function addSafe(left: number, right: number): number {
  return Math.min(Number.MAX_SAFE_INTEGER, left + right);
}

export class ObservationQueue<T extends QueuedObservation> {
  readonly #dropped = new Map<ProtocolDirection, MutableDroppedBatch>();
  readonly #maxPendingObservations: number;
  readonly #onDropped: (batch: DroppedObservationBatch) => Promise<void>;
  readonly #process: (observation: T) => Promise<void>;
  readonly #queue: T[] = [];
  #closed = false;
  #draining: Promise<void> | undefined;

  constructor(options: ObservationQueueOptions<T>) {
    if (
      !Number.isSafeInteger(options.maxPendingObservations) ||
      options.maxPendingObservations < 1
    ) {
      throw new RangeError(
        "maxPendingObservations must be a positive safe integer",
      );
    }
    this.#maxPendingObservations = options.maxPendingObservations;
    this.#onDropped = options.onDropped;
    this.#process = options.process;
  }

  enqueue(observation: T): boolean {
    if (this.#closed) {
      return false;
    }

    if (
      this.#queue.length >= this.#maxPendingObservations ||
      this.#dropped.size > 0
    ) {
      const batch = this.#dropped.get(observation.direction) ?? {
        atMs: observation.atMs,
        observations: 0,
        payloadBytes: 0,
      };
      batch.atMs = Math.max(batch.atMs, observation.atMs);
      batch.observations = addSafe(batch.observations, 1);
      batch.payloadBytes = addSafe(
        batch.payloadBytes,
        observation.payloadBytes,
      );
      this.#dropped.set(observation.direction, batch);
      this.#ensureDrain();
      return false;
    }

    this.#queue.push(observation);
    this.#ensureDrain();
    return true;
  }

  async close(): Promise<void> {
    this.#closed = true;
    do {
      this.#ensureDrain();
      await this.#draining;
    } while (
      this.#draining !== undefined ||
      this.#queue.length > 0 ||
      this.#dropped.size > 0
    );
  }

  #ensureDrain(): void {
    if (this.#draining === undefined) {
      this.#draining = this.#drain().finally(() => {
        this.#draining = undefined;
        if (this.#queue.length > 0 || this.#dropped.size > 0) {
          this.#ensureDrain();
        }
      });
    }
  }

  async #drain(): Promise<void> {
    while (true) {
      await waitForImmediate();
      while (this.#queue.length > 0) {
        const observation = this.#queue.shift();
        if (observation !== undefined) {
          await this.#process(observation);
        }
        await waitForImmediate();
      }

      const dropped = new Map(this.#dropped);
      this.#dropped.clear();
      for (const direction of [
        "client-to-server",
        "server-to-client",
      ] as const) {
        const batch = dropped.get(direction);
        if (batch !== undefined) {
          await this.#onDropped({ direction, ...batch });
        }
      }

      await waitForImmediate();
      if (this.#queue.length === 0 && this.#dropped.size === 0) {
        return;
      }
    }
  }
}
