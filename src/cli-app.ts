export const VERSION = "0.1.0";

export interface CliIo {
  readonly stderr: (text: string) => void;
  readonly stdout: (text: string) => void;
}

const HELP = `Codex App Server Flight Recorder

Privacy-first lifecycle traces for Codex App Server clients.

Usage:
  codex-flight-recorder record --output <prefix> -- <command> [arguments...]
  codex-flight-recorder render <trace.jsonl> --output <report.html>
  codex-flight-recorder --help
  codex-flight-recorder --version

The record and render implementations are being built for v0.1.0.
`;

export function formatHelp(): string {
  return HELP;
}

export function runCli(arguments_: readonly string[], io: CliIo): number {
  const command = arguments_[0];

  if (command === undefined || command === "--help" || command === "-h") {
    io.stdout(formatHelp());
    return 0;
  }

  if (command === "--version" || command === "-v") {
    io.stdout(`${VERSION}\n`);
    return 0;
  }

  if (command === "record" || command === "render") {
    io.stderr(
      `The ${command} command is not implemented in this development build.\n`,
    );
    return 2;
  }

  io.stderr(`Unknown command: ${command}\n\n${formatHelp()}`);
  return 2;
}
