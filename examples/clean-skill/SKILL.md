---
name: clean-skill
description:
  Validate a small Agent Skill package before publication. Use when the user
  asks for a deterministic local quality check.
license: Apache-2.0
compatibility: Requires a host that supports the portable Agent Skills format.
---

# Clean skill

## Goal

Produce a concise validation result for one local skill package without
executing any scanned script.

## Inputs

- A path to a skill directory.
- The configured failure threshold.

## Workflow

1. Confirm that the target is a local directory.
2. Read its `SKILL.md` and the bundled
   [validation checklist](references/checklist.md).
3. Inspect metadata, instructions, and local references.
4. Report each finding with its rule identifier and source location.
5. Verify that the report contains no terminal control characters.

## Output

Return a short list of findings followed by a reminder that static analysis does
not prove a skill is safe.
