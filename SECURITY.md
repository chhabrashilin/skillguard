# Security policy

## Supported versions

Security fixes are applied to the latest released minor version. Before the
first public release, only the `main` branch is supported.

## Reporting a vulnerability

Please use GitHub's private vulnerability reporting feature for this repository.
If it is unavailable, contact the repository owner privately before opening a
public issue. Do not attach live malware, working credentials, private data, or
weaponized payloads to a public report.

Include the affected version, platform, reproduction steps using inert data,
impact, and any suggested mitigation. Maintainers will acknowledge a complete
report when practical, investigate it, and coordinate disclosure. This policy
does not promise a specific response or release timeline.

Good-faith research that avoids privacy violations, service disruption, data
destruction, and unauthorized access is welcome. Testing third-party skills or
systems still requires their owners' permission.

## Scope

In scope:

- Execution of scanned content during a default static scan.
- Path or symlink escape from the intended target.
- Credential exposure in logs or reports.
- Report injection.
- Remote-clone protocol bypass.
- GitHub Action privilege or token misuse.

Static-analysis false negatives are valuable rule-quality reports but are not,
by themselves, product vulnerabilities or proof that a skill is safe.
