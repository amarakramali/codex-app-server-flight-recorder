import { access, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { renderReport } from "../../src/report/render-report.js";
import { readTrace } from "../../src/report/trace-reader.js";

const temporaryDirectories: string[] = [];

async function temporaryDirectory(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "codex-flight-report-"));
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

function header(): Record<string, unknown> {
  return {
    formatVersion: 1,
    privacyMode: "value-free",
    toolVersion: "0.1.0",
    transport: "stdio",
    type: "header",
  };
}

function validRecords(): readonly Record<string, unknown>[] {
  return [
    header(),
    {
      anomalies: [],
      atMs: 2,
      direction: "server-to-client",
      kind: "notification",
      method: "turn/started",
      methodKnown: true,
      payloadBytes: 80,
      refs: { turn: "turn-1" },
      seq: 1,
      shape: [],
      transitions: [{ entity: "turn-1", from: "requested", to: "started" }],
      type: "event",
    },
    {
      anomalies: ["TURN_NOT_COMPLETED"],
      atMs: 12,
      direction: "internal",
      kind: "process",
      payloadBytes: 0,
      seq: 2,
      shape: [],
      status: "completed",
      transitions: [
        { entity: "turn-1", from: "started", to: "open-at-exit" },
        { entity: "connection", from: "opened", to: "closed" },
      ],
      type: "event",
    },
  ];
}

function jsonl(records: readonly Record<string, unknown>[]): string {
  return `${records.map((record) => JSON.stringify(record)).join("\n")}\n`;
}

describe("renderReport", () => {
  it("writes deterministic summary and script-free HTML artifacts", async () => {
    const directory = await temporaryDirectory();
    const tracePath = join(directory, "flight.trace.jsonl");
    const outputPath = join(directory, "flight.report.html");
    await writeFile(tracePath, jsonl(validRecords()), "utf8");

    const result = await renderReport({ outputPath, tracePath });
    const summary = JSON.parse(
      await readFile(result.summaryPath, "utf8"),
    ) as Record<string, unknown>;
    const html = await readFile(result.reportPath, "utf8");

    expect(result).toEqual({
      reportPath: outputPath,
      summaryPath: join(directory, "flight.summary.json"),
    });
    expect(summary).toMatchObject({
      complete: true,
      durationMs: 12,
      eventCount: 2,
      openAtExitCount: 1,
      type: "summary",
    });
    expect(html).toContain("TURN_NOT_COMPLETED");
    expect(html).toContain("turn-1: started → open-at-exit");
    expect(html).not.toMatch(/<script\b/iu);
    expect(html).not.toMatch(/\b(?:href|src)=/iu);
  });

  it("renders a truncated final line with an incomplete warning", async () => {
    const directory = await temporaryDirectory();
    const tracePath = join(directory, "truncated.trace.jsonl");
    const outputPath = join(directory, "truncated.report.html");
    await writeFile(
      tracePath,
      `${JSON.stringify(header())}\n{"type":"event"`,
      "utf8",
    );

    const result = await renderReport({ outputPath, tracePath });
    const summary = JSON.parse(
      await readFile(result.summaryPath, "utf8"),
    ) as Record<string, unknown>;
    const html = await readFile(result.reportPath, "utf8");

    expect(summary.complete).toBe(false);
    expect(summary.eventCount).toBe(0);
    expect(html).toContain("Capture status: <strong>Incomplete</strong>");
  });

  it("rejects raw or unknown method values as an invalid sanitized trace", async () => {
    const directory = await temporaryDirectory();
    const tracePath = join(directory, "unsafe.trace.jsonl");
    const records = [
      header(),
      {
        anomalies: [],
        atMs: 0,
        direction: "server-to-client",
        kind: "notification",
        method: "SECRET_RAW_METHOD_CANARY",
        methodKnown: true,
        payloadBytes: 1,
        seq: 1,
        shape: [],
        type: "event",
      },
    ];
    await writeFile(tracePath, jsonl(records), "utf8");

    await expect(readTrace(tracePath)).rejects.toMatchObject({
      exitCode: 65,
    });
  });

  it("requires an aggregate count for backpressure-drop anomalies", async () => {
    const directory = await temporaryDirectory();
    const tracePath = join(directory, "invalid-drop.trace.jsonl");
    await writeFile(
      tracePath,
      jsonl([
        header(),
        {
          anomalies: ["OBSERVATION_DROPPED_BACKPRESSURE"],
          atMs: 0,
          direction: "client-to-server",
          kind: "unknown",
          payloadBytes: 100,
          seq: 1,
          shape: [],
          type: "event",
        },
      ]),
      "utf8",
    );

    await expect(readTrace(tracePath)).rejects.toMatchObject({ exitCode: 65 });
  });

  it("does not overwrite an existing report or leave the sibling summary", async () => {
    const directory = await temporaryDirectory();
    const tracePath = join(directory, "flight.trace.jsonl");
    const outputPath = join(directory, "flight.report.html");
    const summaryPath = join(directory, "flight.summary.json");
    await writeFile(tracePath, jsonl(validRecords()), "utf8");
    await writeFile(outputPath, "existing", "utf8");

    await expect(renderReport({ outputPath, tracePath })).rejects.toMatchObject(
      {
        exitCode: 2,
      },
    );
    await expect(readFile(outputPath, "utf8")).resolves.toBe("existing");
    await expect(access(summaryPath)).rejects.toBeDefined();
  });
});
