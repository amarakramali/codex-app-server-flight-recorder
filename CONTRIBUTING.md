# Contributing

Thank you for helping make Codex App Server diagnostics safer.

## Development setup

Use Node.js 20 or newer:

```sh
npm install
npm run check
```

Run focused commands while developing:

```sh
npm run format
npm run lint
npm run typecheck
npm test
npm run build
```

## Privacy requirement

Changes to capture, sanitization, aliases, traces, summaries, or reports must
include canary tests proving that raw values cannot reach generated artifacts.
Do not add a raw-capture mode or telemetry.

## Pull requests

Keep changes focused, describe the user-visible behavior, add tests for failure
paths, and update the changelog when appropriate.
