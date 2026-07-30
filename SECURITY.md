# Security Policy

## Supported versions

No public release is supported yet. This file will track supported release lines
beginning with `v0.1.0`.

## Reporting a vulnerability

Do not open a public issue containing credentials, prompts, source code, raw App
Server traffic, or an unsafe trace artifact.

After the public repository is created, use GitHub's private vulnerability
reporting feature. Until then, retain the material locally.

## Security boundaries

- Runtime code must not read Codex credential or session files.
- Runtime code must not make external requests or emit telemetry.
- Raw protocol values must never be persisted.
- Unknown keys and identifiers must be collapsed or aliased before writing.
- Diagnostic failure must not modify App Server traffic.

## Automated checks

Every pull request and push to `main` runs CodeQL plus a Gitleaks scan over the
complete Git history. Gitleaks pull-request comments and finding artifacts are
disabled so a detected secret is not copied into another surface. The
cross-platform CI matrix also audits production dependencies after exercising
the packed CLI in a clean temporary consumer.
