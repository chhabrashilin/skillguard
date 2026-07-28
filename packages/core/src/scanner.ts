import { stat } from "node:fs/promises";
import { dirname, relative } from "node:path";

import { loadBaseline } from "./baseline.js";
import { inferCapabilities } from "./capabilities.js";
import { loadConfiguration } from "./config.js";
import {
  changedFiles,
  discoverSkillManifests,
  filterChangedManifests,
  resolveTarget,
} from "./discovery.js";
import { SkillGuardError } from "./errors.js";
import { parseSkillPackage } from "./parser.js";
import { builtInRules } from "./rules.js";
import { calculateScore } from "./score.js";
import {
  REPORT_SCHEMA_VERSION,
  severities,
  TOOL_VERSION,
  type Finding,
  type RuleContext,
  type ScanOptions,
  type ScanResult,
  type ScanSummary,
  type Severity,
  type SourceDocument,
} from "./types.js";
import {
  createInventoryBudget,
  findingFingerprint,
  isPathInside,
  ruleIdMatches,
  severityMeetsThreshold,
  severityRank,
  toPosixPath,
  wildcardMatches,
} from "./utils.js";

const MAX_FINDING_COUNT = 10_000;

function createSources(
  skill: Awaited<ReturnType<typeof parseSkillPackage>>,
): SourceDocument[] {
  const manifestDirectory = toPosixPath(dirname(skill.relativeManifestPath));
  return skill.files.flatMap((file): SourceDocument[] => {
    if (file.content === undefined) {
      return [];
    }
    const relativePath =
      file.kind === "manifest"
        ? skill.relativeManifestPath
        : manifestDirectory === "."
          ? file.relativePath
          : `${manifestDirectory}/${file.relativePath}`;
    return [
      {
        path: file.path,
        relativePath,
        content: file.content,
        startLineOffset: 1,
        kind:
          file.kind === "script"
            ? "script"
            : file.kind === "manifest"
              ? "manifest"
              : "reference",
      },
    ];
  });
}

function validateSeverity(value: Severity | undefined, option: string): void {
  if (value !== undefined && !severities.includes(value)) {
    throw new SkillGuardError(
      `${option} must be one of ${severities.join(", ")}.`,
    );
  }
}

function shouldIgnoreFinding(
  finding: Finding,
  manifestPath: string,
  cliIgnores: string[],
  configIgnores: Array<{ path: string; rules: string[] }>,
): boolean {
  if (cliIgnores.some((pattern) => ruleIdMatches(pattern, finding.ruleId))) {
    return true;
  }
  return configIgnores.some(
    (entry) =>
      (wildcardMatches(entry.path, manifestPath) ||
        (finding.file !== undefined &&
          wildcardMatches(entry.path, finding.file))) &&
      entry.rules.some((pattern) => ruleIdMatches(pattern, finding.ruleId)),
  );
}

function sortFindings(findings: Finding[]): Finding[] {
  return findings.sort(
    (left, right) =>
      severityRank[left.severity] - severityRank[right.severity] ||
      left.ruleId.localeCompare(right.ruleId) ||
      (left.file ?? "").localeCompare(right.file ?? "") ||
      (left.startLine ?? 0) - (right.startLine ?? 0),
  );
}

function summarize(
  findings: Finding[],
  skillCount: number,
  failOn: Severity,
): ScanSummary {
  const bySeverity: Record<Severity, number> = {
    critical: 0,
    high: 0,
    medium: 0,
    low: 0,
    info: 0,
  };
  for (const finding of findings) {
    bySeverity[finding.severity] += 1;
  }
  const highestSeverity = severities.find(
    (severity) => bySeverity[severity] > 0,
  );
  return {
    skillCount,
    findingCount: findings.length,
    bySeverity,
    failOn,
    ...(highestSeverity === undefined ? {} : { highestSeverity }),
  };
}

export async function scan(
  target = ".",
  options: ScanOptions = {},
): Promise<ScanResult> {
  const started = performance.now();
  const startedAt = new Date().toISOString();
  validateSeverity(options.severity, "--severity");
  validateSeverity(options.failOn, "--fail-on");

  const resolvedTarget = await resolveTarget(
    target,
    options.offline,
    options.signal,
  );

  try {
    const targetStatsPath = resolvedTarget.localPath;
    const localStats = await stat(targetStatsPath);
    const rootPath = localStats.isDirectory()
      ? targetStatsPath
      : dirname(targetStatsPath);
    const { config, path: configurationPath } = await loadConfiguration(
      options.configPath,
      rootPath,
      !resolvedTarget.remote && (options.discoverConfig ?? true),
    );

    for (const configuredRuleId of Object.keys(config.rules)) {
      if (!builtInRules.some((rule) => rule.id === configuredRuleId)) {
        throw new SkillGuardError(
          `Configuration references unknown rule: ${configuredRuleId}`,
        );
      }
    }

    const discoveredManifests = await discoverSkillManifests(
      resolvedTarget.localPath,
      options.signal,
    );
    if (discoveredManifests.length === 0) {
      throw new SkillGuardError(`No SKILL.md files found in ${target}.`);
    }
    let manifests = discoveredManifests;

    if (options.changed) {
      const base =
        options.changedBase ??
        process.env.SKILLGUARD_BASE_SHA ??
        process.env.GITHUB_BASE_SHA ??
        "HEAD~1";
      const changed = await changedFiles(rootPath, base, options.signal);
      const configurationIsAboveTarget =
        configurationPath !== undefined &&
        !isPathInside(rootPath, configurationPath);
      if (changed !== undefined && !configurationIsAboveTarget) {
        manifests = filterChangedManifests(manifests, rootPath, changed);
      }
    }

    const baseline =
      options.baselinePath === undefined
        ? new Set<string>()
        : await loadBaseline(options.baselinePath);
    const skills: ScanResult["skills"] = [];
    const inventoryBudget = createInventoryBudget();
    let detectedFindingCount = 0;
    const discoveredSkillRoots = discoveredManifests.map((manifestPath) =>
      dirname(manifestPath),
    );

    for (const manifestPath of manifests) {
      options.signal?.throwIfAborted();
      const skillRoot = dirname(manifestPath);
      const nestedSkillRoots = new Set(
        discoveredSkillRoots.filter(
          (candidateRoot) =>
            candidateRoot !== skillRoot &&
            isPathInside(skillRoot, candidateRoot),
        ),
      );
      const skill = await parseSkillPackage(
        manifestPath,
        rootPath,
        options.signal,
        nestedSkillRoots,
        inventoryBudget,
      );
      const context: RuleContext = {
        skill,
        sources: createSources(skill),
      };
      const findings: Finding[] = [];
      const scoreFindings: Finding[] = [];

      for (const rule of builtInRules) {
        options.signal?.throwIfAborted();
        const override = config.rules[rule.id];
        if (override?.disabled === true) {
          continue;
        }
        const detected = await rule.detect(context);
        for (const rawFinding of detected) {
          detectedFindingCount += 1;
          if (detectedFindingCount > MAX_FINDING_COUNT) {
            throw new SkillGuardError(
              `Scan produced more than ${MAX_FINDING_COUNT.toLocaleString()} findings and was stopped to protect report consumers.`,
            );
          }
          const finding: Finding = {
            ...rawFinding,
            severity: override?.severity ?? rawFinding.severity,
            fingerprint: "",
          };
          finding.fingerprint = findingFingerprint(finding);
          const ignored = shouldIgnoreFinding(
            finding,
            skill.relativeManifestPath,
            options.ignoreRuleIds ?? [],
            config.ignore,
          );
          if (!ignored) {
            scoreFindings.push(finding);
          }
          if (
            !ignored &&
            !baseline.has(finding.fingerprint) &&
            (options.severity === undefined ||
              severityMeetsThreshold(finding.severity, options.severity))
          ) {
            findings.push(finding);
          }
        }
      }

      const sortedFindings = sortFindings(findings);
      const capabilities = inferCapabilities(context);
      skills.push({
        skill: {
          name:
            skill.metadata.name ??
            dirname(skill.relativeManifestPath).split(/[\\/]/u).at(-1) ??
            "unnamed-skill",
          rootPath: toPosixPath(relative(rootPath, skill.rootPath)) || ".",
          manifestPath: skill.relativeManifestPath,
        },
        findings: sortedFindings,
        score: calculateScore(scoreFindings),
        ...capabilities,
      });
    }

    const allFindings = skills.flatMap((skill) => skill.findings);
    return {
      schemaVersion: REPORT_SCHEMA_VERSION,
      toolVersion: TOOL_VERSION,
      target: resolvedTarget.displayTarget,
      skills,
      summary: summarize(
        allFindings,
        skills.length,
        options.failOn ?? config.failOn,
      ),
      startedAt,
      durationMs: Math.round((performance.now() - started) * 100) / 100,
      disclaimer:
        "Static analysis cannot prove a skill is safe. Manual review is still recommended.",
    };
  } finally {
    await resolvedTarget.cleanup();
  }
}
