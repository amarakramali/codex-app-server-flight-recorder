import { describe, expect, it, vi } from "vitest";

import {
  formatHelp,
  parseRecordArguments,
  runCli,
  type CliRuntime,
  VERSION,
} from "../../src/cli-app.js";

function successfulRuntime(): CliRuntime {
  return {
    record: vi.fn(async () => ({
      captureFailed: false,
      exitCode: 0,
      tracePath: "flight.trace.jsonl",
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
        "--",
        "codex",
        "app-server",
      ]),
    ).toEqual({
      childArguments: ["app-server"],
      childCommand: "codex",
      maxObservedLineBytes: 4096,
      outputPrefix: "flight",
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
    [["--wat", "value", "--", "codex"], "unknown recorder option"],
  ] as const)("rejects invalid record arguments", (arguments_, expected) => {
    expect(() => parseRecordArguments(arguments_)).toThrow(expected);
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
      { record },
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

  it("reports that render is not implemented yet", async () => {
    const result = await invoke(["render"]);

    expect(result.code).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("render command is not implemented");
  });

  it("rejects an unknown command", async () => {
    const result = await invoke(["unknown"]);

    expect(result.code).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("Unknown command: unknown");
    expect(result.stderr).toContain("Usage:");
  });
});
