---
name: build-skillguard
description: Build, audit, test, document, package, or improve the SkillGuard local scanner. Use when implementing its CLI, static rules, SARIF reporter, GitHub Action, fixtures, or release checks.
license: Apache-2.0
---

# Build SkillGuard

## Mission

Keep SkillGuard a small, local-first linter and security scanner for Agent
Skills. The core experience is:

```bash
npx @chhabrashilin/skillguard scan .
```

The scanner must locate `SKILL.md` packages, parse their metadata and
instructions, inventory bounded local resources, inspect scripts as text, and
produce evidence-backed findings. It must work without an account, API key,
hosted service, telemetry, or model call.

## Product priorities

Work in this order:

1. Deterministic cross-platform CLI and stable exit codes.
2. Precise, independently testable rules across specification, trigger
   quality, instruction quality, security, permissions, and portability.
3. Stable JSON and valid SARIF with source locations and fingerprints.
4. A fork-safe GitHub Action with annotations and an honest job summary.
5. Documentation, examples, packaging, and release verification.

Defer the website, playground, optional model review, marketplace integrations,
and behavioral sandbox until the static scanner is reliable.

## Safety invariants

- Treat every scanned repository as hostile input.
- Never execute scanned scripts during a normal scan.
- Bound file count, individual file size, and total scanned bytes.
- Do not follow symlinks, submodules, remote references, or unsafe Git
  protocols.
- Never interpolate scanned content into shell commands.
- Escape terminal and SARIF content.
- Redact secret-like evidence.
- Keep source code local by default and ship no telemetry.
- Never describe a passing result as proof that a skill is safe.

Every finding must carry a stable rule ID, severity, explanation, evidence or
location when available, remediation, documentation link, and confidence.
Heuristic judgments must say so through their confidence.

## Scoring

Findings remain more prominent than scores. Use the documented 100-point model
and preserve score ceilings: any critical finding caps the score at 49; any
high finding caps it at 69. A strong score means only that configured checks
performed well.

## Delivery standard

Add tests with behavioral changes. Verify formatting, linting, type checking,
unit and integration tests, the production build, the packed CLI, and a SARIF
smoke test. Record limitations honestly and leave the repository runnable.

## Output

Return a concise implementation summary, the checks actually run, important
security or compatibility decisions, and any remaining known limitation.
