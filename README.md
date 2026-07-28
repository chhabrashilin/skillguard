<div align="center">

# SkillGuard

**Scan, test, and harden AI Agent Skills before they run on your machine.**

[Getting started](#quick-start) · [Rules](docs/rules.md) ·
[GitHub Action](#github-action) · [Security model](docs/threat-model.md)

</div>

```bash
npx @chhabrashilin/skillguard scan .
```

SkillGuard statically inspects `SKILL.md` packages for specification errors,
dangerous behavior, excessive permissions, weak triggering, broken references,
and portability problems. It is deterministic, local-first, and useful without
an account, API key, hosted service, or model call.

> Static analysis cannot prove that a skill is safe. SkillGuard reports
> observable findings and always recommends manual review.

## Quick start

Node.js 20.19 or newer is required.

```bash
npx @chhabrashilin/skillguard scan ./my-skill
npx @chhabrashilin/skillguard scan . --fail-on high
npx @chhabrashilin/skillguard scan . --format sarif --output skillguard.sarif
npx @chhabrashilin/skillguard scan github:owner/repository
```

For local development:

```bash
npm install
npm run build
node packages/cli/dist/cli.js scan examples/clean-skill
```

The scanner discovers multiple skills recursively and reads scripts as text. It
never executes scanned code.

## What the first release includes

- 57 stable rules covering specification, trigger quality, instruction quality,
  security, permissions, portability, and maintainability.
- Precise file and line locations where static evidence permits.
- Pretty, versioned JSON, and SARIF 2.1.0 output.
- A documented 100-point score with critical and high-severity ceilings.
- YAML configuration, rule overrides, ignore patterns, and baselines.
- Local directories, direct `SKILL.md` files, multi-skill repositories, and
  constrained GitHub HTTPS targets.
- A first-party Action with annotations, job summaries, changed-skill filtering,
  SARIF generation, and optional code-scanning upload.

See [known limitations](docs/threat-model.md#known-limitations) before using
SkillGuard as a CI gate.

## CLI

```text
skillguard scan [target]
skillguard rules [--category security] [--format json]
skillguard explain SG-SEC-001
skillguard init [--github-action]
skillguard baseline create [target]
```

Important scan options:

```text
--format pretty|json|sarif
--output <file>
--severity <level>
--fail-on <level>
--ignore <rule-id>
--config <path>
--ignore-local-config
--no-score
--offline
--changed [base]
--baseline <path>
--quiet
```

Exit codes are stable:

- `0`: configured checks passed.
- `1`: at least one finding met the `--fail-on` threshold.
- `2`: invalid arguments, invalid input, or a scan failure.

Machine-readable output never contains decorative logs. `NO_COLOR` and
non-interactive terminals disable ANSI color.

## Example result

```text
Skill: deploy-production
Score: 0/100 — Critical risk

✖ CRITICAL SG-SEC-001  Remote content piped to a shell
  examples/vulnerable-skill/SKILL.md:19
  A command downloads remote content and executes it through a shell.

Static analysis cannot prove a skill is safe. Manual review is still recommended.
```

Run the included examples:

```bash
node packages/cli/dist/cli.js scan examples/clean-skill
node packages/cli/dist/cli.js scan examples/vulnerable-skill
```

## Configuration

`.skillguard.yml` is data-only YAML and rejects unknown keys:

```yaml
version: 1

extends:
  - recommended

failOn: high

rules:
  SG-TRIG-004: low
  SG-MAINT-003: off

ignore:
  - path: fixtures/**
    rules:
      - SG-SEC-*
```

Precedence is CLI options, local configuration, the extended ruleset, then rule
defaults. See [configuration details](docs/configuration.md).

## GitHub Action

```yaml
name: SkillGuard

on:
  pull_request:
  push:
    branches: [main]

permissions:
  contents: read
  security-events: write

jobs:
  skillguard:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0

      - uses: chhabrashilin/skillguard@v1
        with:
          path: .
          fail-on: high
          changed-only: true
          upload-sarif: true
          github-token: ${{ github.token }}
```

`contents: read` is sufficient for scanning and annotations.
`security-events: write` plus `github-token` is required only when
`upload-sarif` is enabled. Upload failures on fork pull requests are warnings;
the local scan result still controls the job. No pull-request write permission
is requested.

The action emits `sarif`, `findings`, and single-skill `score` outputs. Findings
are rebased to repository-relative paths when `path` selects a subdirectory, so
annotations and code-scanning locations remain accurate.

The Action does not automatically trust a checked-out repository's
`.skillguard.yml`, because a pull request could weaken its own checks. Pass
`config: .skillguard.yml` explicitly when that file is protected and should be
trusted. Remote `github:` scans follow the same rule. Local CLI scans retain
normal configuration discovery; use `--ignore-local-config` when reviewing an
untrusted local checkout.

## Security and privacy

SkillGuard sends nothing during a local scan. Remote scanning contacts only the
explicit GitHub HTTPS target. SARIF is uploaded only when the Action user
enables it and supplies a token. There is no telemetry.

Discovery is bounded to 5,000 files and 5,000 traversed directories. A shared
scan budget limits all discovered skill packages to 5,000 unique files and 20
MiB of inventory, with a 1 MiB limit per readable file. Generated and dependency
directories are skipped, nested skill packages are isolated, and symlinks are
never followed. Reports are capped at 10,000 findings, and remote clones time
out after 60 seconds.

Read the [threat model](docs/threat-model.md) and
[security policy](SECURITY.md).

## Development

```bash
npm install
npm run verify
npm run pack:cli
```

The codebase uses strict TypeScript, npm workspaces, Vitest, ESLint, Prettier,
and a bundled Node action. See [CONTRIBUTING.md](CONTRIBUTING.md) to add a rule.

## Name status

“SkillGuard” is provisional. The July 2026 availability review found an
unrelated `skillguard` npm package, scanner products, an npm scope, and research
using the same name. The package therefore uses the currently unclaimed
`@chhabrashilin/skillguard` coordinate so `npx skillguard` can never run the
unrelated package. Ownership of that npm scope and the final public brand must
still be confirmed before publishing. Identity constants remain isolated to make
a rename mechanical.

## License

Apache-2.0
