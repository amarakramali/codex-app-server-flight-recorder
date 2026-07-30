# Codex App Server Flight Recorder

**See why a Codex App Server session stalled without saving its prompts,
commands, paths, tokens, responses, or original identifiers.**

[![Node.js 20+](https://img.shields.io/badge/Node.js-20%2B-5FA04E)](https://nodejs.org/)
[![License: MIT](https://img.shields.io/badge/License-MIT-2f81f7)](LICENSE)
[![Runtime dependencies: 0](https://img.shields.io/badge/runtime_dependencies-0-78d5c5)](package.json)
[![CI](https://github.com/amarakramali/codex-app-server-flight-recorder/actions/workflows/ci.yml/badge.svg)](https://github.com/amarakramali/codex-app-server-flight-recorder/actions/workflows/ci.yml)
[![Security](https://github.com/amarakramali/codex-app-server-flight-recorder/actions/workflows/security.yml/badge.svg)](https://github.com/amarakramali/codex-app-server-flight-recorder/actions/workflows/security.yml)

![A Codex App Server Flight Recorder report preview showing an overloaded request and an unfinished turn](docs/assets/flight-recorder-report.svg)

Codex App Server Flight Recorder is a local CLI relay for maintainers of Codex
clients, SDKs, IDE integrations, and protocol bridges. It forwards App Server
stdio unchanged, analyzes a bounded copy, and produces a value-free JSONL trace,
deterministic JSON summary, and self-contained HTML lifecycle timeline.

## The problem

App Server traffic is bidirectional: requests, responses, notifications,
approvals, turns, and items interleave. A frozen client may actually be an
earlier unmatched response, pending approval, overloaded server, missing
`item/completed`, or missing terminal `turn/completed`.

Raw JSONL can contain prompts, output, reasoning, commands, absolute paths,
diffs, login details, and tokens. Ordinary logs neither correlate the complete
lifecycle nor create an artifact suitable for a public bug report.

Flight Recorder makes the protocol structure visible while discarding payload
values before anything is written.

## What it gives you

- Transparent binary stdio relay around an explicitly supplied App Server
  command.
- Codex-specific connection, request, thread, turn, item, and server-request
  lifecycle analysis.
- Stable anomaly codes for overloads, unresolved requests, incomplete
  turns/items, malformed lines, queue pressure, and more.
- Value-free aliases such as `request-1`, `thread-1`, and `turn-1` instead of
  original identifiers.
- Incremental JSONL capture that remains useful after an interrupted session.
- Strict offline renderer for deterministic JSON and script-free HTML.
- Bounded diagnostic work: capture may become incomplete under pressure, but it
  never backpressures or mutates protocol traffic.
- Zero runtime dependencies, telemetry, accounts, API keys, or network calls.

## Installation

Node.js 20 or newer is required. Install the verified GitHub release artifact:

```sh
npm install --global https://github.com/amarakramali/codex-app-server-flight-recorder/releases/download/v0.1.0/codex-app-server-flight-recorder-0.1.0.tgz
```

Alternatively, build the package from source:

```sh
git clone https://github.com/amarakramali/codex-app-server-flight-recorder.git
cd codex-app-server-flight-recorder
npm ci
npm pack
npm install --global ./codex-app-server-flight-recorder-0.1.0.tgz
```

The package is not currently distributed through the npm registry. If that
changes in a future release, the installation command will be:

```sh
npm install --global codex-app-server-flight-recorder
```

## Quickstart

Wrap the App Server command configured by your client:

```sh
codex-flight-recorder record --output ./flight -- codex app-server
```

Reproduce the problem and stop the client normally. The recorder creates:

```text
flight.trace.jsonl
flight.summary.json
flight.report.html
```

Open `flight.report.html` in any browser. If capture ended before report
generation, rebuild the report from the incremental trace:

```sh
codex-flight-recorder render ./flight.trace.jsonl \
  --output ./flight.report.html
```

Output files are never overwritten. Choose a new prefix or remove artifacts you
no longer need before another recording.

## Try the reproducible demo

The repository includes a synthetic session in which an item completes, the
server reports overload error `-32001`, and the turn remains open:

```sh
npm ci
npm run demo
```

This rebuilds the project and regenerates all three files through the real
renderer:

- [`demo/flight.trace.jsonl`](demo/flight.trace.jsonl)
- [`demo/flight.summary.json`](demo/flight.summary.json)
- [`demo/flight.report.html`](demo/flight.report.html)

Expected summary:

```json
{
  "complete": true,
  "durationMs": 5612,
  "eventCount": 14,
  "openAtExitCount": 1,
  "transitionCount": 19
}
```

The preview above is regenerated from this summary by the same demo command. The
complete HTML is the renderer's real output. All demo artifacts contain only
synthetic structural metadata and no raw protocol payload.

## Commands

### Record

```text
codex-flight-recorder record
  --output <prefix>
  [--max-observed-line-bytes <bytes>]
  [--silence-threshold-ms <milliseconds>]
  --
  <app-server-command> [arguments...]
```

| Option                      |   Default | Purpose                                                                                |
| --------------------------- | --------: | -------------------------------------------------------------------------------------- |
| `--output`, `-o`            |  required | Prefix for the three local artifacts                                                   |
| `--max-observed-line-bytes` | `1048576` | Skip diagnostic parsing above this per-line byte limit while still forwarding the line |
| `--silence-threshold-ms`    |  disabled | Classify a long gap while a turn is active                                             |
| `--`                        |  required | Separates recorder options from the child command                                      |

The child command and arguments are deliberately excluded from artifacts. Child
stderr passes directly to parent stderr and is never captured.

### Render

```text
codex-flight-recorder render <trace.jsonl> --output <report.html>
```

`render` accepts only Flight Recorder's versioned sanitized trace. Raw App
Server JSONL, unknown fields, unsafe values, unsupported versions, and invalid
state records are rejected.

### Exit codes

|             Code | Meaning                                           |
| ---------------: | ------------------------------------------------- |
|              `0` | Recorder command and child completed successfully |
|              `2` | Invalid arguments or output already exists        |
|             `65` | Invalid sanitized trace passed to `render`        |
|             `69` | Child command unavailable or could not be started |
|            `130` | Child terminated by `SIGINT`                      |
|            `143` | Child terminated by `SIGTERM`                     |
| other child code | Started App Server child's own exit result        |

## How it works

```text
client stdin  ──unchanged──▶  recorder  ──unchanged──▶  app server
client stdout ◀─unchanged──  recorder  ◀─unchanged──  app server
                                 │
                                 └─ bounded clone
                                    → allowlist sanitizer
                                    → lifecycle analyzer
                                    → JSONL trace
                                    → JSON + static HTML
```

The forwarding path is authoritative. Observation runs in a bounded queue and
can record an aggregate drop marker instead of delaying the client. The report
is static HTML with inline CSS, no JavaScript, external fonts, CDNs, images,
tracking pixels, or runtime network access.

See [the accepted MVP architecture](docs/ARCHITECTURE.md) for protocol, failure,
security, data-flow, testing, and release contracts.

## Data and privacy

Persisted information is restricted to:

- relative timing and event order;
- message direction, envelope kind, payload byte length;
- reviewed public method, status, and field names;
- JSON value types and capped collection counts;
- sequential aliases;
- lifecycle transitions, numeric error codes, and anomaly classes.

The recorder does **not** persist payload strings, prompts, model responses,
reasoning, commands, output, file content, diffs, URLs, paths, tokens, raw IDs,
wall-clock timestamps, hostnames, usernames, environment data, child arguments,
or stderr. Runtime code reads no Codex credential or session file and makes no
external request.

On POSIX, artifacts request owner-only `0600` permissions. On Windows, files
inherit the containing directory's ACL. Review [SECURITY.md](SECURITY.md) before
sharing any diagnostic artifact or reporting a vulnerability.

## Known limitations

- Version `0.1.0` supports stdio only; it cannot intercept WebSocket or Unix
  socket transports.
- It must start the App Server child and cannot attach to an existing process.
- It diagnoses protocol structure, not the semantic correctness of prompts or
  model output.
- Unknown future methods are aliased and unknown keys are collapsed, which
  preserves privacy but limits detail until the reviewed vocabulary is updated.
- Diagnostic events may be intentionally dropped under sustained resource
  pressure; the report marks that loss.
- Signal behavior is normalized where Node and the operating system expose the
  relevant process signal.

## Development and verification

```sh
npm ci
npm run check
npm run test:coverage
npm audit --omit=dev
```

`npm run check` runs formatting, linting, strict type checking, 67 unit and
integration tests, production build, package inspection, and an offline clean
tarball installation. The installed CLI smoke verifies byte-identical relay,
privacy canaries, rendering, strict exit codes, and overwrite protection.

GitHub Actions repeats the complete gate on Ubuntu, Windows, and macOS with
Node.js 20 and 24. A separate least-privilege workflow runs CodeQL and scans the
complete Git history with Gitleaks. Dependabot tracks both the npm development
toolchain and workflow actions.

No authenticated Codex call is needed for development or CI.

## Contributing

Changes to capture, sanitization, aliases, traces, summaries, or reports must
include privacy-canary tests proving that raw values cannot reach generated
artifacts. Read [CONTRIBUTING.md](CONTRIBUTING.md) before opening a pull
request.

## License

[MIT](LICENSE)
