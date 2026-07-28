export const TOOL_NAME = "SkillGuard";
export const TOOL_VERSION = "0.1.0";
export const REPORT_SCHEMA_VERSION = "1.0.0";
export const SCORE_VERSION = "1";

export const severities = [
  "critical",
  "high",
  "medium",
  "low",
  "info",
] as const;
export type Severity = (typeof severities)[number];

export const ruleCategories = [
  "specification",
  "trigger",
  "quality",
  "security",
  "permissions",
  "portability",
  "maintainability",
] as const;
export type RuleCategory = (typeof ruleCategories)[number];

export type Confidence = "high" | "medium" | "low";

export interface SkillMetadata {
  name?: string;
  description?: string;
  license?: string;
  compatibility?: string;
  allowedTools?: string[];
  permissions?: Record<string, unknown>;
  raw: Record<string, unknown>;
}

export interface SkillFile {
  path: string;
  relativePath: string;
  extension: string;
  size: number;
  kind: "manifest" | "script" | "reference" | "other";
  content?: string;
}

export interface SkillReference {
  raw: string;
  sourceFile: string;
  line: number;
  resolvedPath?: string;
  external: boolean;
  exists: boolean;
  escapesRoot: boolean;
  caseMismatch?: string;
}

export interface SkillScript {
  path: string;
  relativePath: string;
  language: "shell" | "javascript" | "typescript" | "python" | "powershell";
  content: string;
}

export interface ParseIssue {
  kind: "frontmatter" | "duplicate-key" | "unsupported-key";
  message: string;
  line: number;
}

export interface SkillPackage {
  rootPath: string;
  manifestPath: string;
  relativeManifestPath: string;
  manifestFileName: string;
  metadata: SkillMetadata;
  markdownBody: string;
  manifestContent: string;
  bodyStartLine: number;
  files: SkillFile[];
  references: SkillReference[];
  scripts: SkillScript[];
  parseIssues: ParseIssue[];
}

export interface SafeFix {
  description: string;
  replacement: string;
  startLine: number;
  endLine: number;
}

export interface Finding {
  ruleId: string;
  severity: Severity;
  category: RuleCategory;
  title: string;
  message: string;
  evidence?: string;
  file?: string;
  startLine?: number;
  endLine?: number;
  remediation: string;
  documentationUrl?: string;
  fix?: SafeFix;
  confidence: Confidence;
  fingerprint: string;
}

export interface CategoryScore {
  category: RuleCategory;
  score: number;
  maximum: number;
}

export interface SkillScore {
  value: number;
  label: "Excellent" | "Good" | "Needs review" | "High risk" | "Critical risk";
  version: string;
  categories: CategoryScore[];
}

export interface SkillResult {
  skill: {
    name: string;
    rootPath: string;
    manifestPath: string;
  };
  findings: Finding[];
  score: SkillScore;
  observedCapabilities: string[];
  potentialBlastRadius: string[];
}

export interface ScanSummary {
  skillCount: number;
  findingCount: number;
  bySeverity: Record<Severity, number>;
  highestSeverity?: Severity;
  failOn: Severity;
}

export interface ScanResult {
  schemaVersion: string;
  toolVersion: string;
  target: string;
  skills: SkillResult[];
  summary: ScanSummary;
  startedAt: string;
  durationMs: number;
  disclaimer: string;
}

export interface SourceDocument {
  path: string;
  relativePath: string;
  content: string;
  startLineOffset: number;
  kind: "manifest" | "script" | "reference";
}

export interface RuleContext {
  skill: SkillPackage;
  sources: SourceDocument[];
}

export interface RuleDefinition {
  id: string;
  title: string;
  description: string;
  category: RuleCategory;
  defaultSeverity: Severity;
  tags: string[];
  confidence: Confidence;
  remediation: string;
  detect(
    context: RuleContext,
  ): Promise<Omit<Finding, "fingerprint">[]> | Omit<Finding, "fingerprint">[];
}

export interface RuleOverride {
  severity?: Severity;
  disabled: boolean;
}

export interface IgnoreEntry {
  path: string;
  rules: string[];
}

export interface SkillGuardConfig {
  version: 1;
  extends: string[];
  failOn: Severity;
  rules: Record<string, RuleOverride>;
  ignore: IgnoreEntry[];
}

export interface ScanOptions {
  configPath?: string;
  discoverConfig?: boolean;
  severity?: Severity;
  failOn?: Severity;
  ignoreRuleIds?: string[];
  baselinePath?: string;
  offline?: boolean;
  changed?: boolean;
  changedBase?: string;
  signal?: AbortSignal;
}
