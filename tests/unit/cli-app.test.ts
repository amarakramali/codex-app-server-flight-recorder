import { describe, expect, it, vi } from "vitest";

import {
  formatHelp,
  parseRecordArguments,
  parseRenderArguments,
  runCli,
  type CliRuntime,
  VERSION,
} from "../../src/cli-app.js";
import { TraceFormatError } from "../../src/report/trace-reader.js";

function successfulRuntime(): CliRuntime {
  return {
    record: vi.fn(async () => ({
      captureFailed: false,
      exitCode: 0,
      tracePath: "flight.trace.jsonl",
    })),
    render: vi.fn(async () => ({
      reportPath: "flight.report.html",
      summaryPath: "flight.summary.json",
    })),
  };
}

async function invoke(
  arguments_: readonly string[],
  runtime: CliRuntime = successfulRuntime(),
) {
  let stderr = "";
  let stdout = "";
  const code = await runCli(
    arguments_,
    {
      stderr: (text) => {
        stderr += text;
      },
      stdout: (text) => {
        stdout += text;
      },
    },
    runtime,
  );

  return { code, stderr, stdout };
}

describe("parseRecordArguments", () => {
  it("separates recorder options from the child command", () => {
    expect(
      parseRecordArguments([
        "--output",
        "flight",
        "--max-observed-line-bytes",
        "4096",
        "--silence-threshold-ms",
        "2500",
        "--",
        "codex",
        "app-server",
      ]),
    ).toEqual({
      childArguments: ["app-server"],
      childCommand: "codex",
      maxObservedLineBytes: 4096,
      outputPrefix: "flight",
      silenceThresholdMs: 2500,
    });
  });

  it.each([
    [["--output", "flight"], "requires --"],
    [["--output", "flight", "--"], "requires an App Server command"],
    [["--", "codex"], "requires --output"],
    [
      ["--output", "flight", "--max-observed-line-bytes", "0", "--", "codex"],
      "positive safe integer",
    ],
    [
      ["--output", "flight", "--silence-threshold-ms", "0", "--", "codex"],
      "positive safe integer",
    ],
    [["--wat", "value", "--", "codex"], "unknown recorder option"],
  ] as const)("rejects invalid record arguments", (arguments_, expected) => {
    expect(() => parseRecordArguments(arguments_)).toThrow(expected);
  });
});

describe("parseRenderArguments", () => {
  it("accepts one sanitized trace and one HTML output", () => {
    expect(
      parseRenderArguments([
        "flight.trace.jsonl",
        "--output",
        "flight.report.html",
      ]),
    ).toEqual({
      outputPath: "flight.report.html",
      tracePath: "flight.trace.jsonl",
    });
  });

  it.each([
    [[], "requires a sanitized trace"],
    [["flight.trace.jsonl"], "requires --output"],
    [
      ["one.trace.jsonl", "two.trace.jsonl", "-o", "report.html"],
      "exactly one sanitized trace",
    ],
    [["flight.trace.jsonl", "--wat", "report.html"], "unknown option"],
    [
      ["flight.trace.jsonl", "-o", "report.txt"],
      "requires --output <report.html>",
    ],
  ] as const)("rejects invalid render arguments", (arguments_, expected) => {
    expect(() => parseRenderArguments(arguments_)).toThrow(expected);
  });
});

describe("runCli", () => {
  it("prints help when no command is provided", async () => {
    await expect(invoke([])).resolves.toEqual({
      code: 0,
      stderr: "",
      stdout: formatHelp(),
    });
  });

  it("prints the package version", async () => {
    await expect(invoke(["--version"])).resolves.toEqual({
      code: 0,
      stderr: "",
      stdout: `${VERSION}\n`,
    });
  });

  it("runs record with validated options and returns the child code", async () => {
    const record = vi.fn(async () => ({
      captureFailed: false,
      exitCode: 17,
      tracePath: "session.trace.jsonl",
    }));
    const result = await invoke(
      ["record", "-o", "session", "--", "codex", "app-server"],
      { ...successfulRuntime(), record },
    );

    expect(result).toEqual({ code: 17, stderr: "", stdout: "" });
    expect(record).toHaveBeenCalledWith({
      childArguments: ["app-server"],
      childCommand: "codex",
      maxObservedLineBytes: 1024 * 1024,
      outputPrefix: "session",
      toolVersion: VERSION,
    });
  });

  it("returns a safe usage error before invoking record", async () => {
    const runtime = successfulRuntime();
    const result = await invoke(["record", "--", "codex"], runtime);

    expect(result.code).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("requires --output");
    expect(runtime.record).not.toHaveBeenCalled();
  });

  it("uses the documented missing-child exit code", async () => {
    const result = await invoke(["record", "--output", "flight", "--"]);

    expect(result.code).toBe(69);
    expect(result.stderr).toContain("requires an App Server command");
  });

  it("runs render with validated paths", async () => {
    const render = vi.fn(async () => ({
      reportPath: "flight.report.html",
      summaryPath: "flight.summary.json",
    }));
    const result = await invoke(
      ["render", "flight.trace.jsonl", "--output", "flight.report.html"],
      { ...successfulRuntime(), render },
    );

    expect(result).toEqual({ code: 0, stderr: "", stdout: "" });
    expect(render).toHaveBeenCalledWith({
      outputPath: "flight.report.html",
      tracePath: "flight.trace.jsonl",
    });
  });

  it("returns the stable invalid-trace exit code", async () => {
    const render = vi.fn(async () => {
      throw new TraceFormatError();
    });
    const result = await invoke(
      ["render", "bad.trace.jsonl", "-o", "report.html"],
      { ...successfulRuntime(), render },
    );

    expect(result.code).toBe(65);
    expect(result.stderr).toContain("not a valid sanitized trace");
  });

  it("rejects an unknown command", async () => {
    const result = await invoke(["unknown"]);

    expect(result.code).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("Unknown command: unknown");
    expect(result.stderr).toContain("Usage:");
  });
});
