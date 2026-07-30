# Codex App Server Flight Recorder

Privacy-first lifecycle traces for Codex App Server clients.

The project combines a transparent local stdio relay, a Codex-specific lifecycle
analyzer, a deterministic JSON summary, and a static HTML timeline. Together
they present connection, request, thread, turn, item, and approval lifecycles
without persisting prompts, commands, paths, tokens, or original identifiers.

The implementation is in active development and is not ready for production use.

## Development CLI

```sh
codex-flight-recorder record --output ./flight -- codex app-server
```

The `record` command forwards binary stdio unchanged and writes
`./flight.trace.jsonl`, a versioned value-free structural trace with lifecycle
transitions and anomaly codes.

Add `--silence-threshold-ms <milliseconds>` before `--` to classify long gaps
while a turn remains active. Diagnostic observation uses a bounded queue; if it
overloads, protocol bytes still relay unchanged and the trace records only an
aggregate dropped-observation count.

During capture, the recorder forwards the first `SIGINT` or `SIGTERM` to the App
Server, drains the sanitized trace, and returns the preserved signal exit code
(`130` or `143`). A closed parent output is treated as a disconnect: the child
is terminated while any remaining observed output is locally drained.

```sh
codex-flight-recorder render ./flight.trace.jsonl \
  --output ./flight.report.html
```

`render` strictly validates the sanitized trace, then atomically creates a
script-free HTML timeline and the sibling `./flight.summary.json`. A truncated
final JSONL record is rendered with an explicit incomplete-capture warning;
unknown fields or unsafe values are rejected.

See [the accepted MVP architecture](docs/ARCHITECTURE.md) for the protocol,
privacy, resilience, testing, and release contracts.

## Development

Requires Node.js 20 or newer.

```sh
npm install
npm run check
```

`npm run check` also packs the project, installs that tarball into a clean
temporary consumer with lifecycle scripts disabled, and exercises the installed
CLI end to end.

## Privacy principle

The trace artifact is value-free by construction. It stores recognized public
method and status names, value types, capped collection counts, payload byte
lengths, relative timing, and sequential aliases. It does not store raw payload
values or original identifiers. The MVP has no raw-capture mode and makes no
external request.

## License

MIT
