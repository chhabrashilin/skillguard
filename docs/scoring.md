# Scoring

Score formula version 1 starts each category at its maximum:

| Category            | Points |
| ------------------- | -----: |
| Specification       |     15 |
| Trigger quality     |     15 |
| Instruction quality |     15 |
| Security            |     25 |
| Permissions         |     15 |
| Portability         |      5 |
| Maintainability     |     10 |

For each finding, SkillGuard deducts a fraction of that category's maximum:

| Severity | Deduction |
| -------- | --------: |
| Critical |      100% |
| High     |       70% |
| Medium   |       35% |
| Low      |       15% |
| Info     |        0% |

Each per-finding deduction is rounded up and category scores cannot fall below
zero. Category scores are summed. A critical finding caps the result at 49; if
there is no critical finding, any high finding caps it at 69.

| Score  | Label         |
| ------ | ------------- |
| 90–100 | Excellent     |
| 75–89  | Good          |
| 50–74  | Needs review  |
| 25–49  | High risk     |
| 0–24   | Critical risk |

The labels describe performance under configured static checks. They are not a
security certification. Findings, evidence, and remediation take priority over
the aggregate score.
