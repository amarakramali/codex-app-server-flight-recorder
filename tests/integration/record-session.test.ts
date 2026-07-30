import { EventEmitter } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";

import { afterEach, describe, expect, it } from "vitest";

import { recordSession } from "../../src/record/record-session.js";
import type {
  ForwardedSignal,
  SignalSource,
} from "../../src/record/transport-lifecycle.js";
import { readTrace } from "../../src/report/trace-reader.js";

const temporaryDirectories: string[] = [];

class FakeSignalSource extends EventEmitter implements SignalSource {
  override off(signal: ForwardedSignal, listener: () => void): this {
    return super.off(signal, listener);
  }

  override on(signal: ForwardedSignal, listener: () => void): this {
    return super.on(signal, listener);
  }
}

async function waitForListener(
  source: EventEmitter,
  signal: ForwardedSignal,
): Promise<void> {
  while (source.listenerCount(signal) === 0) {
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}

async function temporaryDirectory(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "codex-flight-recorder-"));
  temporaryDirectories.push(directory);
  return directory;
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { force: true, recursive: true })),
  );
});

describe("recordSession", () => {
  it("forwards byte-identical stdio while writing a value-free trace", async () => {
    const directory = await temporaryDirectory();
    const outputPrefix = join(directory, "session");
    const input = new PassThrough();
    const output = new PassThrough();
    const errorOutput = new PassThrough();
    const outputChunks: Buffer[] = [];
    const errorChunks: Buffer[] = [];
    output.on("data", (chunk: Buffer) => outputChunks.push(Buffer.from(chunk)));
    errorOutput.on("data", (chunk: Buffer) =>
      errorChunks.push(Buffer.from(chunk)),
    );

    const canaries = [
      "SECRET_PROMPT_CANARY",
      "SECRET_COMMAND_CANARY",
      "SECRET_CWD_CANARY",
      "raw-thread-12345",
    ];
    const payload = Buffer.from(
      `${JSON.stringify({
        id: 1,
        method: "turn/start",
        params: {
          command: canaries[1],
          cwd: canaries[2],
          input: canaries[0],
          threadId: canaries[3],
        },
      })}\r\n`,
    );

    const resultPromise = recordSession({
      childArguments: ["-e", "process.stdin.pipe(process.stdout)"],
      childCommand: process.execPath,
      errorOutput,
      input,
      output,
      outputPrefix,
      toolVersion: "0.1.0-test",
    });
    input.end(payload);
    const result = await resultPromise;

    expect(Buffer.concat(outputChunks)).toEqual(payload);
    expect(Buffer.concat(errorChunks).toString("utf8")).toBe("");
    expect(result).toEqual({
      captureFailed: false,
      exitCode: 0,
      tracePath: `${outputPrefix}.trace.jsonl`,
    });

    const trace = await readFile(result.tracePath, "utf8");
    const records = trace
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(records[0]).toEqual({
      formatVersion: 1,
      privacyMode: "value-free",
      toolVersion: "0.1.0-test",
      transport: "stdio",
      type: "header",
    });
    expect(records).toContainEqual(
      expect.objectContaining({
        direction: "client-to-server",
        kind: "client-request",
        method: "turn/start",
        type: "event",
      }),
    );
    expect(records).toContainEqual(
      expect.objectContaining({
        direction: "server-to-client",
        kind: "server-request",
        method: "turn/start",
        type: "event",
      }),
    );
    expect(records.at(-1)).toEqual(
      expect.objectContaining({
        anomalies: expect.arrayContaining([
          "SERVER_REQUEST_UNANSWERED",
          "UNRESOLVED_REQUEST_AT_EXIT",
        ]),
        direction: "internal",
        kind: "process",
        status: "completed",
        transitions: expect.arrayContaining([
          {
            entity: "connection",
            from: "opened",
            to: "closed",
          },
        ]),
      }),
    );
    for (const canary of canaries) {
      expect(trace).not.toContain(canary);
    }
    expect(trace).not.toContain('"id":1');
  });

  it("refuses to overwrite an existing trace", async () => {
    const directory = await temporaryDirectory();
    const outputPrefix = join(directory, "existing");
    await writeFile(`${outputPrefix}.trace.jsonl`, "existing", "utf8");

    const promise = recordSession({
      childArguments: [],
      childCommand: process.execPath,
      errorOutput: new PassThrough(),
      input: new PassThrough(),
      output: new PassThrough(),
      outputPrefix,
      toolVersion: "0.1.0-test",
    });

    await expect(promise).rejects.toMatchObject({
      exitCode: 2,
      safeMessage:
        "Cannot create the requested trace output. Check the path, permissions, and whether the file already exists.",
    });
    await expect(readFile(`${outputPrefix}.trace.jsonl`, "utf8")).resolves.toBe(
      "existing",
    );
  });

  it("keeps relay bytes unchanged when bounded observation overloads", async () => {
    const directory = await temporaryDirectory();
    const outputPrefix = join(directory, "overload");
    const input = new PassThrough();
    const output = new PassThrough();
    const outputChunks: Buffer[] = [];
    output.on("data", (chunk: Buffer) => outputChunks.push(Buffer.from(chunk)));
    const payload = Buffer.from(
      Array.from({ length: 200 }, (_, index) =>
        JSON.stringify({
          method: "warning",
          params: { message: `SECRET_DROP_CANARY_${index}` },
        }),
      ).join("\n") + "\n",
    );

    const resultPromise = recordSession({
      childArguments: ["-e", "process.stdin.pipe(process.stdout)"],
      childCommand: process.execPath,
      errorOutput: new PassThrough(),
      input,
      maxPendingObservations: 1,
      output,
      outputPrefix,
      toolVersion: "0.1.0-test",
    });
    input.end(payload);
    const result = await resultPromise;
    const trace = await readFile(result.tracePath, "utf8");
    const events = trace
      .trim()
      .split("\n")
      .slice(1)
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    const dropEvents = events.filter(
      (event) =>
        Array.isArray(event.anomalies) &&
        event.anomalies.includes("OBSERVATION_DROPPED_BACKPRESSURE"),
    );

    expect(Buffer.concat(outputChunks)).toEqual(payload);
    expect(dropEvents.length).toBeGreaterThan(0);
    expect(
      dropEvents.reduce(
        (sum, event) => sum + Number(event.droppedObservations),
        0,
      ),
    ).toBeGreaterThan(0);
    expect(trace).not.toContain("SECRET_DROP_CANARY");
    await expect(readTrace(result.tracePath)).resolves.toMatchObject({
      complete: true,
    });
  });

  it("reports child spawn failures without copying the command", async () => {
    const directory = await temporaryDirectory();
    const signals = new FakeSignalSource();
    const secretCommand =
      "definitely-not-a-command-SECRET_CHILD_COMMAND_CANARY";

    const promise = recordSession({
      childArguments: [],
      childCommand: secretCommand,
      errorOutput: new PassThrough(),
      input: new PassThrough(),
      output: new PassThrough(),
      outputPrefix: join(directory, "spawn-failure"),
      signalSource: signals,
      toolVersion: "0.1.0-test",
    });

    await expect(promise).rejects.toMatchObject({
      exitCode: 69,
      safeMessage: "Cannot start the requested App Server command.",
    });
    await expect(promise).rejects.not.toThrow(secretCommand);
    expect(signals.listenerCount("SIGINT")).toBe(0);
    expect(signals.listenerCount("SIGTERM")).toBe(0);
  });

  it("forwards SIGTERM once, flushes the trace, and removes listeners", async () => {
    const directory = await temporaryDirectory();
    const input = new PassThrough();
    const signals = new FakeSignalSource();
    const resultPromise = recordSession({
      childArguments: ["-e", "setInterval(()=>{},1000)"],
      childCommand: process.execPath,
      errorOutput: new PassThrough(),
      input,
      output: new PassThrough(),
      outputPrefix: join(directory, "signal"),
      signalSource: signals,
      toolVersion: "0.1.0-test",
    });
    input.end();
    await waitForListener(signals, "SIGTERM");

    signals.emit("SIGTERM");
    signals.emit("SIGTERM");
    const result = await resultPromise;
    const trace = await readTrace(result.tracePath);

    expect(result.exitCode).toBe(143);
    expect(trace.complete).toBe(true);
    expect(trace.events.at(-1)).toMatchObject({
      anomalies: expect.arrayContaining(["CHILD_EXIT_NONZERO"]),
      kind: "process",
      status: "failed",
    });
    expect(signals.listenerCount("SIGINT")).toBe(0);
    expect(signals.listenerCount("SIGTERM")).toBe(0);
  });

  it("terminates and finalizes when the parent output disconnects", async () => {
    const directory = await temporaryDirectory();
    const input = new PassThrough();
    const output = new PassThrough();
    const signals = new FakeSignalSource();
    const resultPromise = recordSession({
      childArguments: ["-e", "setInterval(()=>{},1000)"],
      childCommand: process.execPath,
      errorOutput: new PassThrough(),
      input,
      output,
      outputPrefix: join(directory, "disconnect"),
      signalSource: signals,
      toolVersion: "0.1.0-test",
    });
    input.end();
    await waitForListener(signals, "SIGTERM");

    output.destroy();
    const result = await resultPromise;

    expect(result.exitCode).toBe(143);
    await expect(readTrace(result.tracePath)).resolves.toMatchObject({
      complete: true,
    });
    expect(signals.listenerCount("SIGINT")).toBe(0);
    expect(signals.listenerCount("SIGTERM")).toBe(0);
  });
});
