import {
  DEFAULT_MAX_OBSERVED_LINE_BYTES,
  RecordSessionError,
  recordSession,
  type RecordSessionOptions,
  type RecordSessionResult,
} from "./record/record-session.js";

export const VERSION = "0.1.0";

export interface CliIo {
  readonly stderr: (text: string) => void;
  readonly stdout: (text: string) => void;
}

export interface CliRuntime {
  readonly record: (
    options: Omit<RecordSessionOptions, "errorOutput" | "input" | "output">,
  ) => Promise<RecordSessionResult>;
}

const HELP = `Codex App Server Flight Recorder

Privacy-first lifecycle traces for Codex App Server clients.

Usage:
  codex-flight-recorder record --output <prefix> [--max-observed-line-bytes <bytes>] -- <command> [arguments...]
  codex-flight-recorder render <trace.jsonl> --output <report.html>
  codex-flight-recorder --help
  codex-flight-recorder --version

The render command is being built for v0.1.0.
`;

export function formatHelp(): string {
  return HELP;
}

interface ParsedRecordArguments {
  readonly childArguments: readonly string[];
  readonly childCommand: string;
  readonly maxObservedLineBytes: number;
  readonly outputPrefix: string;
}

function parsePositiveInteger(value: string): number | undefined {
  if (!/^[1-9]\d*$/.test(value)) {
    return undefined;
  }
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : undefined;
}

export function parseRecordArguments(
  arguments_: readonly string[],
): ParsedRecordArguments {
  const separator = arguments_.indexOf("--");
  if (separator === -1) {
    throw new RecordSessionError(
      2,
      "The record command requires -- before the App Server command.",
    );
  }

  const recorderArguments = arguments_.slice(0, separator);
  const child = arguments_.slice(separator + 1);
  if (child.length === 0 || child[0] === undefined) {
    throw new RecordSessionError(
      69,
      "The record command requires an App Server command after --.",
    );
  }

  let outputPrefix: string | undefined;
  let maxObservedLineBytes = DEFAULT_MAX_OBSERVED_LINE_BYTES;
  for (let index = 0; index < recorderArguments.length; index += 1) {
    const argument = recorderArguments[index];
    if (argument === "--output" || argument === "-o") {
      const value = recorderArguments[index + 1];
      if (
        value === undefined ||
        value.length === 0 ||
        outputPrefix !== undefined
      ) {
        throw new RecordSessionError(
          2,
          "The record command requires exactly one non-empty --output value.",
        );
      }
      outputPrefix = value;
      index += 1;
      continue;
    }

    if (argument === "--max-observed-line-bytes") {
      const value = recorderArguments[index + 1];
      const parsed =
        value === undefined ? undefined : parsePositiveInteger(value);
      if (parsed === undefined) {
        throw new RecordSessionError(
          2,
          "--max-observed-line-bytes must be a positive safe integer.",
        );
      }
      maxObservedLineBytes = parsed;
      index += 1;
      continue;
    }

    throw new RecordSessionError(
      2,
      "The record command received an unknown recorder option.",
    );
  }

  if (outputPrefix === undefined) {
    throw new RecordSessionError(
      2,
      "The record command requires --output <prefix>.",
    );
  }

  return {
    childArguments: child.slice(1),
    childCommand: child[0],
    maxObservedLineBytes,
    outputPrefix,
  };
}

function defaultRuntime(): CliRuntime {
  return {
    record: (options) =>
      recordSession({
        ...options,
        errorOutput: process.stderr,
        input: process.stdin,
        output: process.stdout,
      }),
  };
}

export async function runCli(
  arguments_: readonly string[],
  io: CliIo,
  runtime: CliRuntime = defaultRuntime(),
): Promise<number> {
  const command = arguments_[0];

  if (command === undefined || command === "--help" || command === "-h") {
    io.stdout(formatHelp());
    return 0;
  }

  if (command === "--version" || command === "-v") {
    io.stdout(`${VERSION}\n`);
    return 0;
  }

  if (command === "record") {
    try {
      const parsed = parseRecordArguments(arguments_.slice(1));
      const result = await runtime.record({
        ...parsed,
        toolVersion: VERSION,
      });
      return result.exitCode;
    } catch (error) {
      if (error instanceof RecordSessionError) {
        io.stderr(`${error.safeMessage}\n`);
        return error.exitCode;
      }
      io.stderr("Flight Recorder failed without exposing captured data.\n");
      return 1;
    }
  }

  if (command === "render") {
    io.stderr(
      "The render command is not implemented in this development build.\n",
    );
    return 2;
  }

  io.stderr(`Unknown command: ${command}\n\n${formatHelp()}`);
  return 2;
}
