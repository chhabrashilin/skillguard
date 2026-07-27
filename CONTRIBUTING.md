# Contributing

## Setup

Install Node.js 20.19 or newer:

```bash
npm install
npm run verify
```

The repository contains three purposeful workspaces:

- `packages/core`: parsing, bounded discovery, rules, scoring, and reporters.
- `packages/cli`: command parsing, output routing, and stable exit codes.
- `packages/action`: GitHub annotations, summary, and optional SARIF upload.

## Adding a rule

1. Choose the existing category and next stable ID. Published IDs are never
   renumbered or reused.
2. Add the definition to `packages/core/src/rules.ts`.
3. Keep detection deterministic. Mark semantic heuristics with medium or low
   confidence.
4. Add an inert positive fixture, a negative fixture, expected severity, source
   line, message, and remediation test.
5. Document false-positive risks and remediation in `docs/rules.md`.
6. Run the full verification suite.

Rules must not execute target code, access remote references, or emit vague
warnings without evidence. Public malicious fixtures use reserved domains, dummy
tokens, localhost sinks, and non-destructive representations.

## Pull requests

Keep changes focused, update tests and documentation together, and call out
security or compatibility tradeoffs. Do not weaken a test solely to make CI
pass. By contributing, you agree that your work is licensed under Apache-2.0.
