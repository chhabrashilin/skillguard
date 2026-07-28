import { resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

import type { Finding, ScanResult, Severity } from "./types.js";
import { builtInRules } from "./rules.js";
import { escapeTerminal } from "./utils.js";

export interface SarifLog {
  $schema: string;
  version: "2.1.0";
  runs: unknown[];
}

export interface SarifOptions {
  sourceRoot?: string;
}

function sarifLevel(severity: Severity): "error" | "warning" | "note" {
  if (severity === "critical" || severity === "high") {
    return "error";
  }
  if (severity === "medium") {
    return "warning";
  }
  return "note";
}

function clean(value: string): string {
  return escapeTerminal(value);
}

function artifactUri(value: string): string {
  return clean(value)
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
}

function sarifResult(finding: Finding): Record<string, unknown> {
  return {
    ruleId: finding.ruleId,
    level: sarifLevel(finding.severity),
    message: {
      text: clean(`${finding.message} Remediation: ${finding.remediation}`),
    },
    ...(finding.file === undefined
      ? {}
      : {
          locations: [
            {
              physicalLocation: {
                artifactLocation: {
                  uri: artifactUri(finding.file),
                  uriBaseId: "%SRCROOT%",
                },
                ...(finding.startLine === undefined
                  ? {}
                  : {
                      region: {
                        startLine: Math.max(1, finding.startLine),
                        ...(finding.endLine === undefined
                          ? {}
                          : {
                              endLine: Math.max(
                                finding.startLine,
                                finding.endLine,
                              ),
                            }),
                      },
                    }),
              },
            },
          ],
        }),
    partialFingerprints: {
      primaryLocationLineHash: finding.fingerprint,
    },
    properties: {
      severity: finding.severity,
      category: finding.category,
      confidence: finding.confidence,
      ...(finding.evidence === undefined
        ? {}
        : { evidence: clean(finding.evidence) }),
    },
  };
}

export function toSarif(
  result: ScanResult,
  options: SarifOptions = {},
): SarifLog {
  const sourceRootUri =
    options.sourceRoot === undefined
      ? "file:///"
      : (() => {
          const sourceRoot = resolve(options.sourceRoot);
          return pathToFileURL(
            sourceRoot.endsWith(sep) ? sourceRoot : `${sourceRoot}${sep}`,
          ).href;
        })();
  return {
    $schema: "https://json.schemastore.org/sarif-2.1.0-rtm.5.json",
    version: "2.1.0",
    runs: [
      {
        tool: {
          driver: {
            name: "SkillGuard",
            version: result.toolVersion,
            informationUri: "https://github.com/chhabrashilin/skillguard",
            rules: builtInRules.map((rule) => ({
              id: rule.id,
              name: rule.title.replace(/[^A-Za-z0-9]+/gu, ""),
              shortDescription: { text: rule.title },
              fullDescription: { text: rule.description },
              helpUri: `https://github.com/chhabrashilin/skillguard/blob/main/docs/rules.md#${rule.id.toLocaleLowerCase()}`,
              defaultConfiguration: {
                level: sarifLevel(rule.defaultSeverity),
              },
              properties: {
                category: rule.category,
                severity: rule.defaultSeverity,
                tags: rule.tags,
              },
            })),
          },
        },
        invocations: [
          {
            executionSuccessful: true,
            startTimeUtc: result.startedAt,
            endTimeUtc: new Date(
              new Date(result.startedAt).getTime() + result.durationMs,
            ).toISOString(),
            properties: {
              target: clean(result.target),
              disclaimer: result.disclaimer,
            },
          },
        ],
        originalUriBaseIds: {
          "%SRCROOT%": {
            uri: sourceRootUri,
            description: {
              text: "Repository root",
            },
          },
        },
        results: result.skills.flatMap((skill) =>
          skill.findings.map(sarifResult),
        ),
        properties: {
          schemaVersion: result.schemaVersion,
          skillCount: result.summary.skillCount,
          findingCount: result.summary.findingCount,
        },
      },
    ],
  };
}
