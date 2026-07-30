import { describe, expect, it } from "vitest";

import { ObservationQueue } from "../../src/record/observation-queue.js";

describe("ObservationQueue", () => {
  it("bounds pending work and emits one aggregate drop per direction", async () => {
    const processed: number[] = [];
    const dropped: unknown[] = [];
    const queue = new ObservationQueue<{
      readonly atMs: number;
      readonly direction: "client-to-server" | "server-to-client";
      readonly id: number;
      readonly payloadBytes: number;
    }>({
      maxPendingObservations: 1,
      onDropped: async (batch) => {
        dropped.push(batch);
      },
      process: async (observation) => {
        processed.push(observation.id);
      },
    });

    expect(
      queue.enqueue({
        atMs: 1,
        direction: "client-to-server",
        id: 1,
        payloadBytes: 10,
      }),
    ).toBe(true);
    expect(
      queue.enqueue({
        atMs: 2,
        direction: "client-to-server",
        id: 2,
        payloadBytes: 20,
      }),
    ).toBe(false);
    expect(
      queue.enqueue({
        atMs: 3,
        direction: "server-to-client",
        id: 3,
        payloadBytes: 30,
      }),
    ).toBe(false);

    await queue.close();

    expect(processed).toEqual([1]);
    expect(dropped).toEqual([
      {
        atMs: 2,
        direction: "client-to-server",
        observations: 1,
        payloadBytes: 20,
      },
      {
        atMs: 3,
        direction: "server-to-client",
        observations: 1,
        payloadBytes: 30,
      },
    ]);
  });

  it("validates its fixed memory bound", () => {
    expect(
      () =>
        new ObservationQueue({
          maxPendingObservations: 0,
          onDropped: async () => undefined,
          process: async () => undefined,
        }),
    ).toThrow("positive safe integer");
  });
});
