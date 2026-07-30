# Codex App Server Flight Recorder Architecture

Status: accepted for MVP implementation  
Target release: `v0.1.0`  
Last updated: 2026-07-30

## 1. Purpose

Codex App Server clients receive a bidirectional stream of requests, responses,
notifications, approvals, and incremental events. Failures commonly surface as a
frozen UI or timeout even when the cause occurred earlier: a dropped response,
unresolved server request, malformed message, incomplete item, missing terminal
turn event, transport disconnect, or queue overload.

Raw JSONL can reveal prompts, agent output, commands, absolute paths, diffs,
approval context, login data, and tokens. Ordinary application logs do not
reconstruct the protocol lifecycle and are unsafe to attach to a public issue
without manual review.

The Flight Recorder is a transparent local stdio relay that forwards traffic
unchanged, derives a value-free structural trace from a cloned copy, detects
Codex-specific lifecycle anomalies, and produces a self-contained HTML report.

Official protocol basis:

- [Codex App Server documentation](https://developers.openai.com/codex/app-server/)
- [Open-source App Server protocol reference](https://github.com/openai/codex/blob/main/codex-rs/app-server/README.md)

## 2. Target users

- Maintainers of third-party Codex App Server clients and SDKs.
- Authors of IDE integrations, desktop clients, protocol bridges, and remote
  relays.
- Codex contributors preparing a reproducible App Server bug report.

The MVP is not a general Codex end-user monitor.

## 3. Core user journey

Within five minutes, a client maintainer can:

1. Replace their configured App Server command with:

   ```sh
   codex-flight-recorder record --output ./flight -- codex app-server
   ```

2. Reproduce the failing client interaction normally.
3. Stop the client or let the App Server exit.
4. Open `flight.report.html`.
5. See a chronological connection, request, thread, turn, item, and approval
   timeline with the first detected anomaly highlighted.
6. Attach `flight.trace.jsonl` and `flight.report.html` to a bug report without
   exposing captured payload values.

If the process ends before HTML finalization, the maintainer can recover the
report:

```sh
codex-flight-recorder render ./flight.trace.jsonl \
  --output ./flight.report.html
```

## 4. MVP capabilities

1. Spawn an explicitly supplied `codex app-server` command.
2. Relay stdin and stdout byte-for-byte without modifying protocol traffic.
3. Pass the child process's stderr through without persisting it.
4. Observe newline-delimited messages in both directions using a bounded,
   non-blocking diagnostic branch.
5. Parse JSON-RPC envelopes with the optional `jsonrpc` header tolerated but not
   required.
6. Persist only approved structural metadata and deterministic aliases.
7. Correlate connection, request, thread, turn, item, and server-request
   lifecycles.
8. Detect a focused set of transport and lifecycle anomalies.
9. Write a crash-resilient sanitized JSONL trace.
10. Generate a self-contained, script-free HTML timeline and a compact summary.
11. Preserve the child process's exit result.

## 5. Explicit non-goals

- WebSocket or Unix-socket interception.
- Attaching to an already running App Server process.
- Reading `auth.json`, session databases, rollout files, or client logs.
- Capturing raw payload values, even behind an MVP flag.
- Modifying, delaying, replaying, or fabricating requests.
- Live production monitoring or a resident background service.
- Cloud storage, telemetry, analytics, or automatic issue submission.
- Invoking a model or adding any Codex request.
- Validating every payload against a version-specific generated schema.
- Supporting MCP, ACP, or arbitrary JSON-RPC products.
- Guaranteeing that third-party text copied into the report by a user is safe.

## 6. CLI contract

### 6.1 Record

```text
codex-flight-recorder record
  --output <prefix>
  [--max-observed-line-bytes <bytes>]
  [--silence-threshold-ms <milliseconds>]
  --
  <app-server-command> [arguments...]
```

Rules:

- `--output` is required; the tool never chooses a hidden default location.
- Existing artifacts are not overwritten.
- The child command after `--` is required and is never persisted in the report
  because it may contain a sensitive path or argument.
- Only stdio is supported in `v0.1.0`.
- The record command exits with the App Server child's exit code. Recorder
  warnings do not change a successful App Server exit into a failure.
- A failure that occurs before the child starts uses a documented recorder exit
  code.

Generated artifacts:

```text
<prefix>.trace.jsonl
<prefix>.summary.json
<prefix>.report.html
```

### 6.2 Render

```text
codex-flight-recorder render <trace.jsonl> --output <report.html>
```

The render command accepts only the Flight Recorder's versioned sanitized trace
format. It never accepts arbitrary raw App Server traffic in the MVP.

### 6.3 Exit codes

|       Code | Meaning                                                 |
| ---------: | ------------------------------------------------------- |
|        `0` | Recorder command and child completed successfully       |
|        `2` | Invalid recorder arguments or an existing output target |
|       `65` | Invalid sanitized trace passed to `render`              |
|       `69` | Child command unavailable or could not be started       |
| child code | The started App Server child's own exit result          |

## 7. System design

```mermaid
flowchart LR
    Client["Existing App Server client"]
    RelayIn["Client-to-server relay"]
    Server["codex app-server child"]
    RelayOut["Server-to-client relay"]
    Observer["Bounded line observers"]
    Sanitizer["Envelope classifier and sanitizer"]
    Analyzer["Lifecycle state machine"]
    Trace["Sanitized JSONL writer"]
    Report["HTML and summary renderer"]

    Client -->|stdin bytes| RelayIn
    RelayIn -->|unchanged bytes| Server
    Server -->|stdout bytes| RelayOut
    RelayOut -->|unchanged bytes| Client
    RelayIn -. cloned chunks .-> Observer
    RelayOut -. cloned chunks .-> Observer
    Observer --> Sanitizer
    Sanitizer --> Analyzer
    Analyzer --> Trace
    Trace --> Report
```

The forwarding path is authoritative. The diagnostic path may drop diagnostic
data under resource pressure, but it must never delay, mutate, or terminate the
forwarding path.

## 8. Components

### 8.1 CLI and command resolver

- Parses recorder arguments without interpreting child arguments.
- Validates output paths before starting the child.
- Creates artifacts with exclusive-write semantics.
- Starts the child with piped stdin/stdout and inherited environment.
- Does not inspect or serialize the inherited environment.

### 8.2 Transparent relay

- Uses Node streams and binary `Buffer` chunks.
- Applies backpressure from the real destination only.
- Forwards parent stdin to child stdin and child stdout to parent stdout.
- Ends child stdin when client stdin closes.
- Treats a closed parent stdout as client disconnect and terminates the child.
- Passes child stderr directly to parent stderr; stderr is not observed.
- Forwards `SIGINT` and `SIGTERM` where the operating system supports them.
- Flushes the sanitized trace before returning the child's result.

### 8.3 Bounded line observer

Each direction has an independent incremental JSONL framer:

- Accepts arbitrarily split chunks and multiple lines per chunk.
- Supports LF and CRLF for diagnostic parsing.
- Tracks original byte length without storing original bytes after processing.
- Defaults to a 1 MiB observed-line limit.
- If a line exceeds the limit, forwarding continues and the observer emits a
  value-free `OBSERVATION_SKIPPED_OVERSIZE` event.
- Uses a bounded work queue. When the queue is full, it counts discarded
  observations and later emits one `OBSERVATION_DROPPED_BACKPRESSURE` event.
- Never writes diagnostics to stdout.

### 8.4 Envelope classifier

Classifies each parsed object as:

- client request,
- server request,
- response result,
- response error,
- notification,
- unknown envelope, or
- malformed JSON.

Request IDs are scoped by origin because bidirectional JSON-RPC permits each
peer to originate requests. A response is correlated only with a pending request
from the opposite direction.

Malformed lines are forwarded unchanged. The trace retains only direction,
sequence, relative timing, byte length, and the `MALFORMED_JSON` anomaly.

### 8.5 Safe structural sanitizer

The sanitizer follows an allowlist, not a denylist.

Persisted fields may include:

- event sequence and monotonic milliseconds from capture start,
- direction,
- envelope kind,
- recognized public Codex method,
- aliased request/thread/turn/item/server-request references,
- payload byte length,
- recognized lifecycle status,
- numeric JSON-RPC error code,
- recognized `codexErrorInfo` classification,
- allowlisted public field names and JSON value types,
- collection counts capped at a documented maximum,
- state transitions and anomaly codes.

The sanitizer never persists:

- any raw string supplied as a payload value,
- prompts, responses, reasoning, commands, output, diffs, or URLs,
- file or directory paths,
- environment variable names or values,
- access tokens, device codes, account IDs, or login IDs,
- raw JSON-RPC, thread, turn, item, process, or request IDs,
- error messages or additional details,
- unknown object keys,
- child command or arguments,
- wall-clock timestamps, usernames, hostnames, or repository names.

Recognized public method names are stored verbatim. Unrecognized method names
receive per-trace aliases such as `unknown-method-1`.

Recognized protocol field names come from a small reviewed vocabulary. Unknown
object keys collapse to `<dynamic-key>` with only a count and value-type
histogram. Array indexes collapse to `[]`.

Raw identifiers exist only in bounded in-memory alias maps. Aliases are assigned
sequentially (`request-1`, `thread-1`, `turn-1`, `item-1`) and are not
cryptographic hashes, preventing offline dictionary attacks.

### 8.6 Lifecycle analyzer

State domains:

- connection: opened, initialize-seen, initialized-seen, closed;
- requests: pending, resolved, errored, unresolved;
- threads: known, started, archived, unarchived, closed;
- turns: requested, started, completed, interrupted, failed, open-at-exit;
- items: started, delta-observed, completed, open-at-exit;
- server requests: pending, answered, resolved-notified, open-at-exit.

Initial anomaly rules:

| Code                               | Trigger                                         | Severity |
| ---------------------------------- | ----------------------------------------------- | -------- |
| `PRE_INITIALIZE_TRAFFIC`           | Non-initialization request before handshake     | error    |
| `REPEATED_INITIALIZE`              | A second initialize request on one connection   | error    |
| `DUPLICATE_PENDING_REQUEST_ID`     | Origin reuses an unresolved ID                  | error    |
| `UNMATCHED_RESPONSE`               | Response has no opposite-origin pending request | error    |
| `UNRESOLVED_REQUEST_AT_EXIT`       | Request remains pending when stream ends        | warning  |
| `TURN_EVENT_WITHOUT_START`         | Turn event references no observed turn start    | warning  |
| `TURN_NOT_COMPLETED`               | Started turn is open when stream ends           | error    |
| `ITEM_DELTA_BEFORE_START`          | Delta appears before `item/started`             | warning  |
| `ITEM_NOT_COMPLETED`               | Started item is open when stream ends           | error    |
| `SERVER_REQUEST_UNANSWERED`        | Server request has no client response           | error    |
| `SERVER_REQUEST_NOT_RESOLVED`      | Answered request lacks resolution event         | warning  |
| `SERVER_OVERLOADED`                | JSON-RPC error `-32001` observed                | error    |
| `LONG_ACTIVE_TURN_SILENCE`         | Configured gap while a turn is active           | info     |
| `MALFORMED_JSON`                   | Observer cannot parse a framed line             | error    |
| `OBSERVATION_SKIPPED_OVERSIZE`     | Diagnostic line exceeds limit                   | warning  |
| `OBSERVATION_DROPPED_BACKPRESSURE` | Diagnostic queue discards work                  | warning  |
| `CHILD_EXIT_NONZERO`               | App Server exits non-zero                       | error    |

Unknown methods and fields do not fail analysis. They are recorded as
forward-compatible informational events.

### 8.7 Trace writer

- Writes a versioned header as the first JSONL record.
- Appends one sanitized event per line.
- Uses exclusive creation and never overwrites an existing trace.
- Flushes records incrementally so a hard client failure still leaves useful
  evidence.
- On write failure, emits one concise warning to stderr, disables further
  capture, and keeps relaying protocol traffic.
- Never writes a partially generated HTML report directly to its final name.

### 8.8 Report renderer

- Reads only the sanitized trace schema.
- Validates format version and record shapes.
- Produces a static document with:
  - capture duration and completeness,
  - anomaly counts by severity,
  - initialization and connection state,
  - request correlation table,
  - thread/turn/item/server-request timeline,
  - first-cause candidates,
  - dropped/oversized observation warnings,
  - privacy statement and trace-format version.
- Uses semantic HTML, inline CSS, and `<details>` elements.
- Includes no JavaScript, external font, CDN, image, tracking pixel, or network
  link required for rendering.
- Escapes every generated text node even though the trace schema is value-free.
- Writes to a sibling temporary file and atomically renames on success.

## 9. Sanitized trace format

The file begins with:

```json
{
  "type": "header",
  "formatVersion": 1,
  "toolVersion": "0.1.0",
  "transport": "stdio",
  "privacyMode": "value-free"
}
```

An event has this conceptual shape:

```json
{
  "type": "event",
  "seq": 12,
  "atMs": 482,
  "direction": "server-to-client",
  "kind": "notification",
  "method": "item/completed",
  "refs": {
    "thread": "thread-1",
    "turn": "turn-1",
    "item": "item-2"
  },
  "payloadBytes": 428,
  "shape": [{ "path": "params.item.status", "type": "string" }],
  "transitions": [{ "entity": "item-2", "from": "started", "to": "completed" }],
  "anomalies": []
}
```

The example's field path is emitted only because every segment belongs to the
reviewed public vocabulary. No string value from the original payload appears.

Format evolution rules:

- Additive optional fields are allowed within one major format version.
- A reader rejects a newer unsupported major version.
- Trace-format changes are listed in the changelog.
- The report displays the format version and tool version separately.

## 10. Data flow and data boundaries

1. The user's existing client writes App Server JSONL to the recorder's stdin.
2. The relay forwards the same bytes to the spawned App Server.
3. The observer receives a bounded in-memory copy.
4. The sanitizer extracts approved structural facts and immediately discards the
   parsed raw object.
5. The analyzer updates bounded state and emits sanitized records.
6. The trace writer stores those records locally.
7. The App Server's stdout follows the same process in the other direction.
8. On termination, the renderer reads the sanitized trace and creates local
   summary and HTML artifacts.

Data leaving the device: none.

Data intentionally not read:

- Codex credential files,
- session databases,
- persisted conversations,
- workspace files,
- browser state,
- system keychains,
- network traffic outside the observed child stream.

## 11. Security and privacy model

### 11.1 Trust assumptions

- The user intentionally chooses the client session and output directory.
- The supplied child command is trusted to be the intended Codex binary.
- The App Server and client are not hostile processes attempting local code
  execution through the recorder.
- The generated artifacts may later be shared publicly, so privacy must not
  depend on user review.

### 11.2 Controls

- Allowlist-based serialization is the primary privacy boundary.
- Raw payloads are never written, even temporarily.
- Unknown keys and methods are aliased or collapsed.
- Absolute time and machine-identifying metadata are omitted.
- Report HTML is script-free and performs no network access.
- POSIX artifacts request owner-only permissions (`0600`); Windows uses the
  containing directory's ACL and documents that behavior.
- Output files use exclusive creation.
- No telemetry, update check, API call, or DNS lookup exists in runtime code.
- No secrets are accepted through recorder-specific environment variables.
- The tool does not log child arguments or environment on failure.

### 11.3 Privacy verification

Fixtures inject unique canaries into every sensitive category:

- prompt and agent text,
- command and output,
- absolute Windows and POSIX paths,
- file diff,
- bearer/API/refresh token,
- login URL and device code,
- account and organization identifiers,
- environment key and value,
- dynamic object key,
- error message,
- raw request/thread/turn/item IDs.

Tests recursively scan the trace, summary, HTML, stdout diagnostics, and
recorder-owned stderr for all canaries. Any occurrence fails CI.

## 12. Failure behavior

| Failure                       | Required behavior                                          |
| ----------------------------- | ---------------------------------------------------------- |
| Missing child command         | Fail before capture with exit `69`                         |
| Invalid arguments             | Fail before capture with exit `2`                          |
| Output already exists         | Refuse to overwrite; exit `2`                              |
| Output directory not writable | Fail before child start                                    |
| Child spawn error             | Print value-free error class; exit `69`                    |
| Client stdin closes           | End child stdin and continue draining output               |
| Client stdout consumer closes | Terminate child and finalize available trace               |
| Malformed JSONL               | Forward unchanged; record structural anomaly               |
| Oversized JSONL               | Forward unchanged; skip diagnostic payload                 |
| Unknown protocol method       | Alias it and continue                                      |
| App Server error response     | Correlate code/classification; do not store message        |
| Diagnostic queue full         | Drop observations, count them, keep forwarding             |
| Disk full after start         | Disable capture, warn once, keep forwarding                |
| Renderer failure              | Keep JSONL; do not leave final partial HTML                |
| Child exits non-zero          | Finalize trace and return child code                       |
| `SIGINT` / `SIGTERM`          | Forward once, drain, finalize, preserve termination result |
| Hard kill / power loss        | Incremental JSONL may remain; `render` reports truncation  |
| No internet                   | Full functionality remains available                       |
| Unsupported transport         | Fail explicitly before child start                         |

Rate limits and upstream API failures are observed only if the App Server
reports them. The recorder never retries or changes those requests.

## 13. Technology choices

### Runtime

- TypeScript with strict compiler settings.
- Node.js 20 or newer.
- ECMAScript modules.
- Node built-ins only at runtime: `child_process`, `stream`, `fs`, `path`,
  `process`, and `util`.

Rationale:

- Node is already common in the Codex client ecosystem.
- Its cross-platform child-process and stream support fits a stdio relay.
- A zero-runtime-dependency package minimizes supply-chain and install risk.
- Static HTML can be generated without a browser framework or server.

### Development tooling

- TypeScript for build and type checking.
- ESLint with TypeScript rules.
- Prettier for formatting.
- Vitest for unit and integration tests.
- npm package lifecycle and `npm pack` for release artifacts.
- GitHub Actions for the cross-platform matrix.
- CodeQL and a full-history secret scan before release.

## 14. Repository layout

```text
codex-app-server-flight-recorder/
├── .github/
│   └── workflows/
├── demo/
├── docs/
│   └── ARCHITECTURE.md
├── fixtures/
│   ├── healthy/
│   ├── stalled-turn/
│   ├── malformed/
│   └── secret-canaries/
├── src/
│   ├── analyze/
│   │   ├── lifecycle.ts
│   │   └── rules.ts
│   ├── protocol/
│   │   ├── aliases.ts
│   │   ├── envelope.ts
│   │   ├── sanitize.ts
│   │   └── vocabulary.ts
│   ├── record/
│   │   ├── line-observer.ts
│   │   └── relay.ts
│   ├── report/
│   │   ├── html.ts
│   │   ├── summary.ts
│   │   └── trace-writer.ts
│   ├── cli.ts
│   └── types.ts
├── tests/
│   ├── e2e/
│   ├── integration/
│   └── unit/
├── CHANGELOG.md
├── CONTRIBUTING.md
├── LICENSE
├── README.md
├── SECURITY.md
├── package.json
├── tsconfig.json
└── vitest.config.ts
```

## 15. Test strategy

### Unit tests

- JSONL framing across every chunk boundary.
- Multiple messages per chunk, CRLF input, and trailing partial lines.
- Envelope classification in both directions.
- Request-ID scoping and alias stability.
- Allowlisted vocabulary and dynamic-key collapse.
- Every lifecycle transition and anomaly rule.
- HTML escaping and format-version validation.
- Artifact naming and overwrite prevention.

### Deterministic privacy tests

- Canary coverage for every sensitive category in section 11.3.
- Unknown nested objects, arrays, map keys, and future-looking fields.
- Error messages containing secrets and absolute paths.
- Malformed JSON containing canary text.
- Assertions that canaries are absent from every generated artifact and
  recorder-owned diagnostic.

### Integration tests

- Fake client -> recorder -> fake App Server byte equality in both directions.
- Randomized chunk splits without traffic mutation.
- Slow destination backpressure.
- Diagnostic queue overflow without relay delay.
- Disk-write failure after forwarding starts.
- Child non-zero exit and stderr passthrough.
- Graceful stdin close and signal propagation on Linux, macOS, and Windows.

### End-to-end tests

- Install the packed tarball into a clean temporary project.
- Record and render healthy, failed, stalled, malformed, oversized, and
  secret-bearing synthetic sessions.
- Verify CLI help and documented commands.
- Verify a stalled fixture produces `TURN_NOT_COMPLETED`.
- Verify a healthy fixture produces no error-severity anomaly.
- Verify static HTML opens without external resources.

### Build and security checks

- Formatting, linting, strict typecheck, tests, and build.
- `npm pack --dry-run` content inspection.
- Production dependency audit.
- Secret scan over full history.
- CodeQL for JavaScript/TypeScript.
- CI matrix: Ubuntu, Windows, and macOS on Node.js 20 and 24.

Live authenticated Codex calls are not required in CI and are not part of the
MVP test suite.

## 16. Packaging and release

- npm package and executable: `codex-app-server-flight-recorder`.
- Binary name: `codex-flight-recorder`.
- The exact npm package name returned `E404` (unclaimed) on 2026-07-30.
- License: MIT.
- Minimum runtime: Node.js 20.
- First version: `0.1.0`.
- Release tag: `v0.1.0`.
- GitHub release artifact: the exact `npm pack` tarball plus `SHA256SUMS`.
- Installation:

  ```sh
  npm install --global codex-app-server-flight-recorder
  ```

- Repository topics:
  - `codex`
  - `openai`
  - `app-server`
  - `json-rpc`
  - `observability`
  - `debugging`
  - `privacy`
  - `developer-tools`

The README demo will use only synthetic traffic and will show the stalled-turn
timeline beside the value-free JSONL excerpt.

## 17. MVP acceptance gates

The implementation can enter `TESTING` only when all are true:

1. A synthetic client and server exchange identical bytes through the relay.
2. Recorder work cannot backpressure the forwarding path.
3. A healthy trace is correlated without error anomalies.
4. A stalled turn is reported as `TURN_NOT_COMPLETED`.
5. A pending approval is reported as `SERVER_REQUEST_UNANSWERED`.
6. Malformed and oversized messages still reach the destination unchanged.
7. All privacy canaries are absent from all artifacts.
8. A truncated trace can still be rendered with a completeness warning.
9. Linux, macOS, and Windows child-process tests pass.
10. The packed CLI installs and executes in a clean directory.

## 18. Architecture decisions

### ADR-001: Transparent relay over log ingestion

Accepted. A relay observes both protocol directions with exact ordering and
correlation. Ordinary stderr logs cannot guarantee that view.

### ADR-002: Value-free capture over redact-after-capture

Accepted. Sensitive values are never serialized. Denylist redaction is too
fragile for evolving protocol payloads and unknown dynamic keys.

### ADR-003: Diagnostic loss over protocol interference

Accepted. Under memory, CPU, or disk pressure, the recorder sacrifices
diagnostic completeness before it affects the client/App Server stream.

### ADR-004: Static report over local web application

Accepted. A script-free HTML artifact is easier to inspect, share, archive, and
security-review, and requires no resident service or browser permissions.

### ADR-005: Stdio-only first release

Accepted. Stdio is the default documented transport and allows a small
cross-platform MVP. Experimental WebSocket and Unix-socket transports would
multiply lifecycle and security complexity before the core value is proven.

### ADR-006: Zero runtime dependencies

Accepted. The required relay, parser, analyzer, writer, and renderer can be
built with Node.js primitives, reducing installation and supply-chain risk.
