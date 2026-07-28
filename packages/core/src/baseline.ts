import { SkillGuardError } from "./errors.js";
import type { ScanResult } from "./types.js";
import { readTextFileBounded } from "./utils.js";

export interface SkillGuardBaseline {
  version: 1;
  generatedAt: string;
  target: string;
  fingerprints: string[];
}

export async function loadBaseline(path: string): Promise<Set<string>> {
  let value: unknown;
  try {
    value = JSON.parse(await readTextFileBounded(path)) as unknown;
  } catch (error) {
    throw new SkillGuardError(`Unable to read baseline: ${path}`, {
      cause: error,
    });
  }

  if (
    typeof value !== "object" ||
    value === null ||
    Array.isArray(value) ||
    (value as { version?: unknown }).version !== 1 ||
    !Array.isArray((value as { fingerprints?: unknown }).fingerprints) ||
    !(value as { fingerprints: unknown[] }).fingerprints.every(
      (entry): entry is string =>
        typeof entry === "string" && /^[a-f0-9]{64}$/u.test(entry),
    )
  ) {
    throw new SkillGuardError(
      "Baseline must use schema version 1 and contain a fingerprints array.",
    );
  }

  return new Set((value as { fingerprints: string[] }).fingerprints);
}

export function createBaseline(result: ScanResult): SkillGuardBaseline {
  return {
    version: 1,
    generatedAt: new Date().toISOString(),
    target: result.target,
    fingerprints: [
      ...new Set(
        result.skills.flatMap((skill) =>
          skill.findings.map((finding) => finding.fingerprint),
        ),
      ),
    ].sort(),
  };
}
