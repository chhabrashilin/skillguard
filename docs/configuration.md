# Configuration

SkillGuard looks for `.skillguard.yml` from the scan root upward. Use
`--config <path>` to select an exact file. Configuration is non-executable YAML,
uses schema version 1, rejects duplicate and unknown keys, and limits aliases
while materializing YAML.

## Schema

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

- `extends` currently accepts only `recommended`.
- `failOn` accepts `critical`, `high`, `medium`, `low`, or `info`.
- A rule value may be a severity, `warning` (medium), `error` (high), `off`, or
  an object with `enabled` and `severity`.
- Ignore paths and rule IDs accept `*`, `**`, and `?`.

Precedence, from strongest to weakest:

1. CLI arguments.
2. Local configuration.
3. The extended recommended ruleset.
4. Each rule's default severity.

## Baselines

```bash
skillguard baseline create . --output .skillguard-baseline.json
skillguard scan . --baseline .skillguard-baseline.json
```

A baseline stores stable finding fingerprints and suppresses matching results.
It does not fix or lower the risk of existing findings. Baselined findings
therefore continue to affect the score even though they are omitted from the
finding list and exit-code decision. Review and shrink baselines over time.

## Changed skills

`--changed [base]` uses `git diff --relative --name-only base...HEAD`. If Git
history is not available, SkillGuard conservatively scans every discovered
skill. In CI, check out full enough history to include the base commit. A
changed `.skillguard.yml` rescans every skill below that configuration. When an
automatically discovered configuration is above a subdirectory target,
SkillGuard also falls back to a full scan so an ancestor configuration change
cannot bypass the gate.
