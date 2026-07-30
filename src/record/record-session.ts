import { spawn } from "node:child_process";
import { performance } from "node:perf_hooks";
import type { Readable, Writable } from "node:stream";
import { finished } from "node:stream/promises";

import { LifecycleAnalyzer } from "../analyze/lifecycle-analyzer.js";
import { TraceSanitizer } from "../protocol/sanitize.js";
import type { Direction } from "../protocol/trace-types.js";
import { LineObserver, ObservingTransform } from "./line-observer.js";
import {
  ObservationQueue,
  type QueuedObservation,
} from "./observation-queue.js";
import { TraceWriter } from "./trace-writer.js";
import {
  childExitCode,
  PROCESS_SIGNAL_SOURCE,
  type SignalSource,
  TransportLifecycle,
} from "./transport-lifecycle.js";

export const DEFAULT_MAX_OBSERVED_LINE_BYTES = 1024 * 1024;
export const DEFAULT_MAX_PENDING_OBSERVATIONS = 256;

export interface RecordSessionOptions {
  readonly childArguments: readonly string[];
  readonly childCommand: string;
  readonly errorOutput: Writable;
  readonly input: Readable;
  readonly maxObservedLineBytes?: number;
  readonly maxPendingObservations?: number;
  readonly output: Writable;
  readonly outputPrefix: string;
  readonly silenceThresholdMs?: number;
  readonly signalSource?: SignalSource;
  readonly toolVersion: string;
}

export interface RecordSessionResult {
  readonly captureFailed: boolean;
  readonly exitCode: number;
  readonly tracePath: string;
}

export class RecordSessionError extends Error {
  readonly exitCode: 2 | 69;
  readonly safeMessage: string;

  constructor(exitCode: 2 | 69, safeMessage: string) {
    super(safeMessage);
    this.name = "RecordSessionError";
    this.exitCode = exitCode;
    this.safeMessage = safeMessage;
  }
}

function observe(
  direction: Exclude<Direction, "internal">,
  queue: ObservationQueue<ProtocolObservation>,
  maxLineBytes: number,
  now: () => number,
): ObservingTransform {
  return new ObservingTransform(
    new LineObserver({
      maxLineBytes,
      onLine: ({ line, payloadBytes }) => {
        queue.enqueue({
          atMs: now(),
          direction,
          kind: "line",
          line,
          payloadBytes,
        });
      },
      onOversize: ({ payloadBytes }) => {
        queue.enqueue({
          atMs: now(),
          direction,
          kind: "oversize",
          payloadBytes,
        });
      },
    }),
  );
}

type ProtocolObservation = QueuedObservation &
  (
    | { readonly kind: "line"; readonly line: Buffer }
    | { readonly kind: "oversize" }
  );

function waitForChild(
  child: ReturnType<typeof spawn>,
): Promise<{ code: number | null; signal: NodeJS.Signals | null }> {
  return new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code, signal) => resolve({ code, signal }));
  });
}

export async function recordSession(
  options: RecordSessionOptions,
): Promise<RecordSessionResult> {
  const tracePath = `${options.outputPrefix}.trace.jsonl`;
  let captureFailed = false;
  let writer: TraceWriter;
  try {
    writer = await TraceWriter.create({
      onFailure: () => {
        captureFailed = true;
        options.errorOutput.write(
          "Flight Recorder capture disabled after a local write failure; protocol forwarding continues.\n",
        );
      },
      path: tracePath,
      toolVersion: options.toolVersion,
    });
  } catch {
    throw new RecordSessionError(
      2,
      "Cannot create the requested trace output. Check the path, permissions, and whether the file already exists.",
    );
  }

  const startedAt = performance.now();
  const sanitizer = new TraceSanitizer();
  const analyzer = new LifecycleAnalyzer(
    options.silenceThresholdMs === undefined
      ? {}
      : { silenceThresholdMs: options.silenceThresholdMs },
  );
  const maxLineBytes =
    options.maxObservedLineBytes ?? DEFAULT_MAX_OBSERVED_LINE_BYTES;
  const maxPendingObservations =
    options.maxPendingObservations ?? DEFAULT_MAX_PENDING_OBSERVATIONS;
  const now = () => performance.now() - startedAt;
  const observationQueue = new ObservationQueue<ProtocolObservation>({
    maxPendingObservations,
    onDropped: async ({ atMs, direction, observations, payloadBytes }) => {
      await writer.append(
        analyzer.analyze(
          sanitizer.droppedBackpressure({
            atMs,
            direction,
            observations,
            payloadBytes,
          }),
        ),
      );
    },
    process: async (observation) => {
      const event =
        observation.kind === "line"
          ? sanitizer.sanitizeLine({
              atMs: observation.atMs,
              direction: observation.direction,
              line: observation.line,
              payloadBytes: observation.payloadBytes,
            })
          : sanitizer.skippedOversize({
              atMs: observation.atMs,
              direction: observation.direction,
              payloadBytes: observation.payloadBytes,
            });
      await writer.append(analyzer.analyze(event));
    },
  });

  const child = spawn(options.childCommand, [...options.childArguments], {
    env: process.env,
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });

  const clientObserver = observe(
    "client-to-server",
    observationQueue,
    maxLineBytes,
    now,
  );
  const serverObserver = observe(
    "server-to-client",
    observationQueue,
    maxLineBytes,
    now,
  );

  options.input.pipe(clientObserver).pipe(child.stdin);
  child.stdout.pipe(serverObserver).pipe(options.output, { end: false });
  child.stderr.pipe(options.errorOutput, { end: false });
  const transportLifecycle = new TransportLifecycle({
    childEvents: child,
    killChild: (signal) => child.kill(signal),
    onOutputDisconnect: () => {
      serverObserver.unpipe(options.output);
      serverObserver.resume();
    },
    outputEvents: options.output,
    signalSource: options.signalSource ?? PROCESS_SIGNAL_SOURCE,
  });

  child.stdin.on("error", (error: NodeJS.ErrnoException) => {
    if (error.code !== "EPIPE") {
      options.errorOutput.write(
        "Flight Recorder could not continue forwarding client input.\n",
      );
    }
  });

  let childResult: { code: number | null; signal: NodeJS.Signals | null };
  try {
    childResult = await waitForChild(child);
  } catch {
    transportLifecycle.dispose();
    options.input.unpipe(clientObserver);
    clientObserver.unpipe(child.stdin);
    child.stdout.unpipe(serverObserver);
    clientObserver.destroy();
    serverObserver.destroy();
    await observationQueue.close().catch(() => undefined);
    await writer.close().catch(() => undefined);
    throw new RecordSessionError(
      69,
      "Cannot start the requested App Server command.",
    );
  }

  transportLifecycle.dispose();
  options.input.unpipe(clientObserver);
  clientObserver.unpipe(child.stdin);
  if (!clientObserver.writableEnded) {
    clientObserver.end();
  }

  await Promise.all([
    finished(clientObserver).catch(() => undefined),
    finished(serverObserver).catch(() => undefined),
    finished(child.stderr).catch(() => undefined),
  ]);

  const exitCode = childExitCode(childResult.code, childResult.signal);
  await observationQueue.close();
  await writer.append(
    analyzer.analyze(
      sanitizer.childExit(performance.now() - startedAt, exitCode),
    ),
  );
  await writer.close();

  return { captureFailed, exitCode, tracePath };
}
