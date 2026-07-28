import { access } from "node:fs/promises";
import { dirname, resolve } from "node:path";

import { parseDocument } from "yaml";

import { SkillGuardError } from "./errors.js";
import { readTextFileBounded } from "./utils.js";
import {
  ruleCategories,
  severities,
  type IgnoreEntry,
  type RuleOverride,
  type Severity,
  type SkillGuardConfig,
} from "./types.js";

const defaultConfig: SkillGuardConfig = {
  version: 1,
  extends: ["recommended"],
  failOn: "high",
  rules: {},
  ignore: [],
};

const allowedTopLevelKeys = new Set([
  "version",
  "extends",
  "failOn",
  "rules",
  "ignore",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value) as unknown;
  return prototype === Object.prototype || prototype === null;
}

function severityFromConfig(value: unknown, location: string): Severity {
  const normalized =
    typeof value === "string" ? value.toLocaleLowerCase() : undefined;
  if (normalized !== undefined && severities.includes(normalized as Severity)) {
    return normalized as Severity;
  }
  if (normalized === "warning") {
    return "medium";
  }
  if (normalized === "error") {
    return "high";
  }
  throw new SkillGuardError(
    `${location} must be one of critical, high, medium, low, info, warning, or error.`,
  );
}

function parseRuleOverride(value: unknown, ruleId: string): RuleOverride {
  if (value === "off" || value === false) {
    return { disabled: true };
  }
  if (typeof value === "string") {
    return {
      disabled: false,
      severity: severityFromConfig(value, `rules.${ruleId}`),
    };
  }
  if (isRecord(value)) {
    const unknown = Object.keys(value).filter(
      (key) => key !== "severity" && key !== "enabled",
    );
    if (unknown.length > 0) {
      throw new SkillGuardError(
        `Unknown key in rules.${ruleId}: ${unknown.join(", ")}`,
      );
    }
    if (value.enabled !== undefined && typeof value.enabled !== "boolean") {
      throw new SkillGuardError(`rules.${ruleId}.enabled must be a boolean.`);
    }
    return {
      disabled: value.enabled === false,
      ...(value.severity === undefined
        ? {}
        : {
            severity: severityFromConfig(
              value.severity,
              `rules.${ruleId}.severity`,
            ),
          }),
    };
  }
  throw new SkillGuardError(
    `rules.${ruleId} must be a severity, "off", or an override object.`,
  );
}

function parseIgnore(value: unknown): IgnoreEntry[] {
  if (value === undefined) {
    return [];
  }
  if (!Array.isArray(value)) {
    throw new SkillGuardError("ignore must be an array.");
  }

  return value.map((entry, index) => {
    if (!isRecord(entry)) {
      throw new SkillGuardError(`ignore[${index}] must be an object.`);
    }
    const unknown = Object.keys(entry).filter(
      (key) => key !== "path" && key !== "rules",
    );
    if (unknown.length > 0) {
      throw new SkillGuardError(
        `Unknown key in ignore[${index}]: ${unknown.join(", ")}`,
      );
    }
    if (
      typeof entry.path !== "string" ||
      !Array.isArray(entry.rules) ||
      !entry.rules.every((rule): rule is string => typeof rule === "string")
    ) {
      throw new SkillGuardError(
        `ignore[${index}] requires a string path and an array of rule IDs.`,
      );
    }
    return { path: entry.path, rules: entry.rules };
  });
}

function parseConfig(value: unknown): SkillGuardConfig {
  if (!isRecord(value)) {
    throw new SkillGuardError("Configuration must be a YAML mapping.");
  }
  const unknownKeys = Object.keys(value).filter(
    (key) => !allowedTopLevelKeys.has(key),
  );
  if (unknownKeys.length > 0) {
    throw new SkillGuardError(
      `Unknown configuration key${unknownKeys.length === 1 ? "" : "s"}: ${unknownKeys.join(", ")}`,
    );
  }
  if (value.version !== 1) {
    throw new SkillGuardError("Configuration version must be 1.");
  }

  const extended =
    value.extends === undefined
      ? ["recommended"]
      : typeof value.extends === "string"
        ? [value.extends]
        : Array.isArray(value.extends) &&
            value.extends.every(
              (entry): entry is string => typeof entry === "string",
            )
          ? value.extends
          : undefined;
  if (
    extended === undefined ||
    extended.length !== 1 ||
    extended[0] !== "recommended"
  ) {
    throw new SkillGuardError(
      "extends currently supports only the built-in recommended ruleset.",
    );
  }

  if (value.rules !== undefined && !isRecord(value.rules)) {
    throw new SkillGuardError("rules must be a mapping.");
  }
  const rules: Record<string, RuleOverride> = {};
  for (const [ruleId, override] of Object.entries(value.rules ?? {})) {
    if (!/^SG-(?:META|TRIG|QUAL|SEC|PERM|PORT|MAINT)-\d{3}$/u.test(ruleId)) {
      throw new SkillGuardError(`Invalid rule identifier in config: ${ruleId}`);
    }
    rules[ruleId] = parseRuleOverride(override, ruleId);
  }

  return {
    version: 1,
    extends: extended,
    failOn:
      value.failOn === undefined
        ? "high"
        : severityFromConfig(value.failOn, "failOn"),
    rules,
    ignore: parseIgnore(value.ignore),
  };
}

export async function findConfiguration(
  explicitPath: string | undefined,
  startPath: string,
): Promise<string | undefined> {
  if (explicitPath !== undefined) {
    const absolutePath = resolve(explicitPath);
    try {
      await access(absolutePath);
      return absolutePath;
    } catch (error) {
      throw new SkillGuardError(
        `Configuration file not found: ${explicitPath}`,
        {
          cause: error,
        },
      );
    }
  }

  let directory = resolve(startPath);
  try {
    const candidate = resolve(directory, ".skillguard.yml");
    await access(candidate);
    return candidate;
  } catch {
    // Search parents below.
  }

  while (true) {
    const parent = dirname(directory);
    if (parent === directory) {
      return undefined;
    }
    directory = parent;
    const candidate = resolve(directory, ".skillguard.yml");
    try {
      await access(candidate);
      return candidate;
    } catch {
      // Continue toward the filesystem root.
    }
  }
}

export async function loadConfiguration(
  explicitPath: string | undefined,
  startPath: string,
  discover = true,
): Promise<{ config: SkillGuardConfig; path?: string }> {
  if (explicitPath === undefined && !discover) {
    return { config: structuredClone(defaultConfig) };
  }
  const configurationPath = await findConfiguration(explicitPath, startPath);
  if (configurationPath === undefined) {
    return { config: structuredClone(defaultConfig) };
  }

  const content = await readTextFileBounded(configurationPath);
  const document = parseDocument(content, {
    prettyErrors: false,
    uniqueKeys: true,
  });
  if (document.errors.length > 0) {
    throw new SkillGuardError(
      `Invalid configuration at ${configurationPath}: ${document.errors[0]?.message ?? "YAML parse error"}`,
    );
  }

  return {
    config: parseConfig(document.toJS({ maxAliasCount: 20 }) as unknown),
    path: configurationPath,
  };
}

export function defaultConfiguration(): SkillGuardConfig {
  return structuredClone(defaultConfig);
}

export const configurationCategories = ruleCategories;
