import type { Finding, RuleCategory, ScanResult, Severity } from "./types.js";
import { escapeTerminal, severityRank } from "./utils.js";
import { toSarif } from "./sarif.js";

export type OutputFormat = "pretty" | "json" | "sarif";

export interface PrettyOptions {
  color?: boolean;
  score?: boolean;
  quiet?: boolean;
  sarifSourceRoot?: string;
}

const severitySymbol: Record<Severity, string> = {
  critical: "✖",
  high: "✖",
  medium: "▲",
  low: "△",
  info: "●",
};

const categoryLabel: Record<RuleCategory, string> = {
  specification: "Specification",
  trigger: "Trigger quality",
  quality: "Instruction quality",
  security: "Security",
  permissions: "Permissions",
  portability: "Portability",
  maintainability: "Maintainability",
};

function colorize(value: string, severity: Severity, enabled: boolean): string {
  if (!enabled) {
    return value;
  }
  const code: Record<Severity, number> = {
    critical: 31,
    high: 31,
    medium: 33,
    low: 36,
    info: 90,
  };
  return `\u001B[${code[severity]}m${value}\u001B[0m`;
}

function findingLocation(finding: Finding): string {
  if (finding.file === undefined) {
    return "";
  }
  return `  ${escapeTerminal(finding.file)}${finding.startLine === undefined ? "" : `:${finding.startLine}`}`;
}

export function formatPretty(
  result: ScanResult,
  options: PrettyOptions = {},
): string {
  const color =
    options.color !== false &&
    process.env.NO_COLOR === undefined &&
    process.env.TERM !== "dumb";
  const lines: string[] = [`SkillGuard v${result.toolVersion}`];

  if (options.quiet) {
    lines.push(
      `${result.summary.findingCount} finding${result.summary.findingCount === 1 ? "" : "s"} in ${result.summary.skillCount} skill${result.summary.skillCount === 1 ? "" : "s"}`,
    );
    return lines.join("\n");
  }

  for (const skill of result.skills) {
    lines.push("", `Skill: ${escapeTerminal(skill.skill.name)}`);
    lines.push(`Manifest: ${escapeTerminal(skill.skill.manifestPath)}`);
    if (options.score !== false) {
      lines.push(`Score: ${skill.score.value}/100 — ${skill.score.label}`);
      for (const category of skill.score.categories) {
        lines.push(
          `  ${categoryLabel[category.category].padEnd(20)} ${String(category.score).padStart(2)}/${category.maximum}`,
        );
      }
    }

    if (skill.findings.length === 0) {
      lines.push("");
      if (skill.score.value < 100) {
        lines.push(
          "No reportable findings remain after severity filtering or baseline suppression.",
          "The score still reflects enabled findings detected before those output filters.",
        );
      } else {
        lines.push("No known findings detected by the configured checks.");
      }
      lines.push("Manual review is still recommended.");
    } else {
      lines.push("");
      for (const finding of [...skill.findings].sort(
        (left, right) =>
          severityRank[left.severity] - severityRank[right.severity],
      )) {
        const severity = finding.severity.toLocaleUpperCase();
        lines.push(
          `${colorize(`${severitySymbol[finding.severity]} ${severity.padEnd(8)}`, finding.severity, color)} ${finding.ruleId}  ${escapeTerminal(finding.title)}`,
        );
        const location = findingLocation(finding);
        if (location !== "") {
          lines.push(location);
        }
        lines.push(`  ${escapeTerminal(finding.message)}`);
        if (finding.evidence !== undefined) {
          lines.push(`  Evidence: ${escapeTerminal(finding.evidence)}`);
        }
        lines.push(`  Fix: ${escapeTerminal(finding.remediation)}`, "");
      }
    }

    if (skill.observedCapabilities.length > 0) {
      lines.push("Observed capabilities:");
      for (const capability of skill.observedCapabilities) {
        lines.push(`  - ${escapeTerminal(capability)}`);
      }
    }
    if (skill.potentialBlastRadius.length > 0) {
      lines.push("Potential blast radius:");
      for (const radius of skill.potentialBlastRadius) {
        lines.push(`  - ${escapeTerminal(radius)}`);
      }
    }
  }

  const counts = result.summary.bySeverity;
  lines.push(
    "",
    `${counts.critical} critical, ${counts.high} high, ${counts.medium} medium, ${counts.low} low, ${counts.info} info`,
    `Scanned ${result.summary.skillCount} skill${result.summary.skillCount === 1 ? "" : "s"} in ${result.durationMs.toFixed(0)}ms.`,
    result.disclaimer,
  );
  return lines
    .join("\n")
    .replace(/\n{3,}/gu, "\n\n")
    .trimEnd();
}

export function formatReport(
  result: ScanResult,
  format: OutputFormat,
  options?: PrettyOptions,
): string {
  if (format === "json") {
    return `${JSON.stringify(result, null, 2)}\n`;
  }
  if (format === "sarif") {
    return `${JSON.stringify(
      toSarif(
        result,
        options?.sarifSourceRoot === undefined
          ? {}
          : { sourceRoot: options.sarifSourceRoot },
      ),
      null,
      2,
    )}\n`;
  }
  return `${formatPretty(result, options)}\n`;
}
