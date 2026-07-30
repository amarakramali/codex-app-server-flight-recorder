import { describe, expect, it } from "vitest";

import { formatHelp, runCli, VERSION } from "../../src/cli-app.js";

function invoke(arguments_: readonly string[]) {
  let stderr = "";
  let stdout = "";
  const code = runCli(arguments_, {
    stderr: (text) => {
      stderr += text;
    },
    stdout: (text) => {
      stdout += text;
    },
  });

  return { code, stderr, stdout };
}

describe("runCli", () => {
  it("prints help when no command is provided", () => {
    expect(invoke([])).toEqual({
      code: 0,
      stderr: "",
      stdout: formatHelp(),
    });
  });

  it("prints the package version", () => {
    expect(invoke(["--version"])).toEqual({
      code: 0,
      stderr: "",
      stdout: `${VERSION}\n`,
    });
  });

  it.each(["record", "render"])(
    "reports that %s is not implemented yet",
    (command) => {
      const result = invoke([command]);

      expect(result.code).toBe(2);
      expect(result.stdout).toBe("");
      expect(result.stderr).toContain(
        `The ${command} command is not implemented`,
      );
    },
  );

  it("rejects an unknown command", () => {
    const result = invoke(["unknown"]);

    expect(result.code).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("Unknown command: unknown");
    expect(result.stderr).toContain("Usage:");
  });
});
