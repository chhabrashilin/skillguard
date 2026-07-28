# Threat model

SkillGuard treats every target as hostile input.

## Assets and trust boundaries

The scanner protects the developer workstation, repository, CI token, terminal,
and generated reports. Local filesystem content and remote repositories are
untrusted. The Node runtime, installed SkillGuard package, Git executable, and
explicit configuration are inside the trusted computing base.

## Threats and controls

### Malicious files and repositories

- Scripts are read as text and never executed.
- Discovery skips dependency, generated, VCS, and cache directories.
- Individual readable files are limited to 1 MiB, inventories to 5,000 files,
  and total file bytes to 20 MiB. The inventory budget is shared across every
  skill in one scan, discovery also bounds files and traversed directories, and
  reports stop at 10,000 findings.
- Text is read through one regular-file handle into a fixed-size buffer, so a
  file that grows after inspection cannot bypass the per-file limit.
- Direct symlink targets and symlinked configuration or baseline files are
  rejected. Symlinked package entries and references are not followed.
- Nested skill roots are isolated so a parent package cannot duplicate or
  misattribute a child package's findings.
- Relative references are resolved against canonical package boundaries.
- YAML aliases are bounded when converted to JavaScript values.
- Scanned strings are never interpolated into shell commands.

### Remote Git targets

- Only `github:owner/repository` and credential-free GitHub HTTPS URLs are
  accepted.
- Clones are shallow, single-branch, non-interactive, and do not fetch
  submodules or LFS objects.
- Remote clones time out after 60 seconds and cannot supply their own scanner
  configuration unless the caller provides an explicit trusted config path.
- File-protocol transport is disabled.
- Temporary clone directories use an unpredictable OS-managed name and are
  boundary-checked before recursive removal.

### Report injection

- Terminal control sequences and non-printing control characters are removed.
- SARIF values are sanitized, path segments are URI-encoded, source-root
  metadata identifies the actual Action workspace, and locations remain
  repository-relative.
- Secret-like evidence is redacted centrally before fingerprinting or reporting,
  including tokens, bearer credentials, key-value secrets, and private keys.
- JSON is serialized through the platform encoder.

### CI privilege abuse

- Scanning needs only `contents: read`.
- Code-scanning upload is explicit and needs `security-events: write`.
- SARIF output refuses symlink destinations, creates missing directories safely
  inside the workspace, and is replaced atomically.
- Upload errors, including expected fork restrictions, do not erase the local
  scan result.
- The action does not write pull-request comments.

### Supply chain

- Release builds use a lockfile.
- CI performs `npm audit`, type checking, tests, package smoke tests, and
  generated bundle verification.
- The Action bundle removes runtime install steps.

### Denial of service

File and repository size are bounded, regular expressions avoid nested unbounded
quantifiers, Git is shallow, and public APIs accept an abort signal. The scanner
does not yet place each parser or rule in a separate process.

### False confidence

Every report says that static analysis cannot prove safety. A passing scan means
only that configured rules found no known issue. Scores have severity ceilings
so a serious finding cannot be hidden by unrelated quality points.

## Known limitations

- Static patterns cannot reliably infer intent or runtime behavior.
- Shell, JavaScript/TypeScript, Python, and PowerShell receive textual analysis;
  SkillGuard does not yet construct full language ASTs.
- External links are not fetched or freshness-checked.
- Archives, package registries, non-GitHub remotes, Git submodules, and local
  model review are intentionally unsupported.
- Git does not provide a portable hard byte cap for clone transfer or checkout.
  Remote clones have a 60-second timeout, and discovery/inventory limits apply
  immediately after checkout, but a very large default branch can consume
  temporary disk before those post-clone checks run.
- Symlinks are skipped rather than modeled, so a package depending on a
  legitimate symlink may report a broken reference.
- Changed-skill scanning needs the Git base commit locally; otherwise it falls
  back to a full scan. It also scans fully when a configuration above a
  subdirectory target could otherwise be missed. Git revisions are constrained,
  deletions are included, and external diff/text-conversion hooks are disabled.
- Direct SARIF upload uses GitHub's REST API and may be unavailable for fork
  pull requests with restricted tokens.

These limits favor a small, auditable static gate. Behavioral execution belongs
in a future explicit sandbox, never in the default scanner.
