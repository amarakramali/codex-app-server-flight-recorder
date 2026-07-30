import { spawn } from "node:child_process";
import { performance } from "node:perf_hooks";
import type { Readable, Writable } from "node:stream";
import { finished } from "node:stream/promises";

import { LifecycleAnalyzer } from "../analyze/lifecycle-analyzer.js";
import { TraceSanitizer } from "../protocol/sanitize.js";
import type { Direction } from "../protocol/trace-types.js";
import { LineObserver, ObservingTransform } from "./line-observer.js";
import { TraceWriter } from "./trace-writer.js";

export const DEFAULT_MAX_OBSERVED_LINE_BYTES = 1024 * 1024;

export interface RecordSessionOptions {
  readonly childArguments: readonly string[];
  readonly childCommand: string;
  readonly errorOutput: Writable;
  readonly input: Readable;
  readonly maxObservedLineBytes?: number;
  readonly output: Writable;
  readonly outputPrefix: string;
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
  sanitizer: TraceSanitizer,
  analyzer: LifecycleAnalyzer,
  writer: TraceWriter,
  startedAt: number,
  maxLineBytes: number,
): ObservingTransform {
  const now = () => performance.now() - startedAt;
  return new ObservingTransform(
    new LineObserver({
      maxLineBytes,
      onLine: ({ line, payloadBytes }) => {
        writer.append(
          analyzer.analyze(
            sanitizer.sanitizeLine({
              atMs: now(),
              direction,
              line,
              payloadBytes,
            }),
          ),
        );
      },
      onOversize: ({ payloadBytes }) => {
        writer.append(
          analyzer.analyze(
            sanitizer.skippedOversize({
              atMs: now(),
              direction,
              payloadBytes,
            }),
          ),
        );
      },
    }),
  );
}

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
  const analyzer = new LifecycleAnalyzer();
  const maxLineBytes =
    options.maxObservedLineBytes ?? DEFAULT_MAX_OBSERVED_LINE_BYTES;

  const child = spawn(options.childCommand, [...options.childArguments], {
    env: process.env,
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });

  const clientObserver = observe(
    "client-to-server",
    sanitizer,
    analyzer,
    writer,
    startedAt,
    maxLineBytes,
  );
  const serverObserver = observe(
    "server-to-client",
    sanitizer,
    analyzer,
    writer,
    startedAt,
    maxLineBytes,
  );

  options.input.pipe(clientObserver).pipe(child.stdin);
  child.stdout.pipe(serverObserver).pipe(options.output, { end: false });
  child.stderr.pipe(options.errorOutput, { end: false });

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
    options.input.unpipe(clientObserver);
    clientObserver.unpipe(child.stdin);
    await writer.close().catch(() => undefined);
    throw new RecordSessionError(
      69,
      "Cannot start the requested App Server command.",
    );
  }

  options.input.unpipe(clientObserver);
  clientObserver.unpipe(child.stdin);
  if (!clientObserver.writableEnded) {
    clientObserver.end();
  }

  await Promise.all([
    finished(serverObserver).catch(() => undefined),
    finished(child.stderr).catch(() => undefined),
  ]);

  const exitCode = childResult.code ?? (childResult.signal === null ? 1 : 128);
  writer.append(
    analyzer.analyze(
      sanitizer.childExit(performance.now() - startedAt, exitCode),
    ),
  );
  await writer.close();

  return { captureFailed, exitCode, tracePath };
}
