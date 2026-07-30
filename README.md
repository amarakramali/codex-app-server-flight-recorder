# Codex App Server Flight Recorder

Privacy-first lifecycle traces for Codex App Server clients.

The project is building a transparent local stdio relay that will correlate
Codex connection, request, thread, turn, item, and approval lifecycles without
persisting prompts, commands, paths, tokens, or original identifiers.

The implementation is in active development and is not ready for installation or
production use.

## Planned CLI

```sh
codex-flight-recorder record --output ./flight -- codex app-server
codex-flight-recorder render ./flight.trace.jsonl \
  --output ./flight.report.html
```

See [the accepted MVP architecture](docs/ARCHITECTURE.md) for the protocol,
privacy, resilience, testing, and release contracts.

## Development

Requires Node.js 20 or newer.

```sh
npm install
npm run check
```

## Privacy principle

The default artifact is value-free by construction. The MVP will not contain a
raw-capture mode and will make no external request.

## License

MIT
