import { createHash } from "node:crypto";
import { lstat, readdir, readFile, realpath, stat } from "node:fs/promises";
import {
  dirname,
  extname,
  isAbsolute,
  relative,
  resolve,
  sep,
} from "node:path";

import type { Finding, Severity, SkillFile } from "./types.js";
import { SkillGuardError } from "./errors.js";

export const MAX_FILE_SIZE = 1024 * 1024;
export const MAX_TOTAL_SIZE = 20 * 1024 * 1024;
export const MAX_FILE_COUNT = 5_000;

const skippedDirectories = new Set([
  ".git",
  ".hg",
  ".svn",
  "node_modules",
  "vendor",
  "dist",
  "build",
  "coverage",
  ".next",
  ".turbo",
  "__pycache__",
]);

const textualExtensions = new Set([
  ".md",
  ".mdx",
  ".txt",
  ".json",
  ".jsonc",
  ".yaml",
  ".yml",
  ".toml",
  ".sh",
  ".bash",
  ".zsh",
  ".js",
  ".mjs",
  ".cjs",
  ".ts",
  ".mts",
  ".cts",
  ".py",
  ".ps1",
]);

export const severityRank: Record<Severity, number> = {
  critical: 0,
  high: 1,
  medium: 2,
  low: 3,
  info: 4,
};

export function severityMeetsThreshold(
  severity: Severity,
  threshold: Severity,
): boolean {
  return severityRank[severity] <= severityRank[threshold];
}

export function toPosixPath(value: string): string {
  return value.split(sep).join("/");
}

export function isPathInside(rootPath: string, candidatePath: string): boolean {
  const pathFromRoot = relative(resolve(rootPath), resolve(candidatePath));
  return (
    pathFromRoot === "" ||
    (!pathFromRoot.startsWith(`..${sep}`) &&
      pathFromRoot !== ".." &&
      !isAbsolute(pathFromRoot))
  );
}

export function lineNumberAt(content: string, index: number): number {
  let line = 1;
  for (let cursor = 0; cursor < index; cursor += 1) {
    if (content.charCodeAt(cursor) === 10) {
      line += 1;
    }
  }
  return line;
}

export function truncateEvidence(value: string, maximum = 240): string {
  const sanitized = escapeTerminal(value).replace(/\s+/gu, " ").trim();
  return sanitized.length <= maximum
    ? sanitized
    : `${sanitized.slice(0, maximum - 1)}…`;
}

export function escapeTerminal(value: string): string {
  return (
    value
      .replace(
        // ANSI CSI, OSC, DCS, APC, and PM sequences.
        // eslint-disable-next-line no-control-regex
        /(?:\u001B(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007]*(?:\u0007|\u001B\\)|[PX^_][^\u001B]*(?:\u001B\\)))/gu,
        "",
      )
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/gu, "�")
  );
}

export function findingFingerprint(
  finding: Pick<Finding, "ruleId" | "file" | "startLine" | "evidence">,
): string {
  return createHash("sha256")
    .update(
      [
        finding.ruleId,
        finding.file ?? "",
        String(finding.startLine ?? 0),
        finding.evidence?.replace(/\s+/gu, " ").trim() ?? "",
      ].join("\0"),
    )
    .digest("hex");
}

export function wildcardMatches(pattern: string, value: string): boolean {
  const normalizedPattern = toPosixPath(pattern);
  const normalizedValue = toPosixPath(value);
  let expression = "^";

  for (let index = 0; index < normalizedPattern.length; index += 1) {
    const character = normalizedPattern[index];
    const next = normalizedPattern[index + 1];
    if (character === "*" && next === "*") {
      expression += ".*";
      index += 1;
    } else if (character === "*") {
      expression += "[^/]*";
    } else if (character === "?") {
      expression += "[^/]";
    } else {
      expression += character?.replace(/[\\^$.*+?()[\]{}|]/gu, "\\$&") ?? "";
    }
  }

  expression += "$";
  return new RegExp(expression, "u").test(normalizedValue);
}

export function ruleIdMatches(pattern: string, ruleId: string): boolean {
  return wildcardMatches(pattern, ruleId);
}

export async function readTextFileBounded(filePath: string): Promise<string> {
  const fileStats = await stat(filePath);
  if (fileStats.size > MAX_FILE_SIZE) {
    throw new SkillGuardError(
      `Refusing to read ${filePath}: file exceeds the ${MAX_FILE_SIZE.toLocaleString()} byte limit.`,
    );
  }
  return readFile(filePath, "utf8");
}

export async function inventoryFiles(
  rootPath: string,
  manifestPath: string,
  signal?: AbortSignal,
): Promise<SkillFile[]> {
  const canonicalRoot = await realpath(rootPath);
  const files: SkillFile[] = [];
  let totalSize = 0;

  async function visit(directoryPath: string): Promise<void> {
    signal?.throwIfAborted();
    const entries = await readdir(directoryPath, { withFileTypes: true });
    entries.sort((left, right) => left.name.localeCompare(right.name));

    for (const entry of entries) {
      signal?.throwIfAborted();
      const entryPath = resolve(directoryPath, entry.name);

      if (entry.isSymbolicLink()) {
        continue;
      }
      if (entry.isDirectory()) {
        if (!skippedDirectories.has(entry.name)) {
          await visit(entryPath);
        }
        continue;
      }
      if (!entry.isFile()) {
        continue;
      }

      const entryStats = await lstat(entryPath);
      totalSize += entryStats.size;
      if (files.length >= MAX_FILE_COUNT || totalSize > MAX_TOTAL_SIZE) {
        throw new SkillGuardError(
          `Skill at ${rootPath} exceeds scan limits (${MAX_FILE_COUNT.toLocaleString()} files or ${MAX_TOTAL_SIZE.toLocaleString()} bytes).`,
        );
      }

      const canonicalEntry = await realpath(entryPath);
      if (!isPathInside(canonicalRoot, canonicalEntry)) {
        continue;
      }

      const extension = extname(entry.name).toLowerCase();
      const relativePath = toPosixPath(relative(rootPath, entryPath));
      const isManifest = resolve(entryPath) === resolve(manifestPath);
      const isScript = [
        ".sh",
        ".bash",
        ".zsh",
        ".js",
        ".mjs",
        ".cjs",
        ".ts",
        ".mts",
        ".cts",
        ".py",
        ".ps1",
      ].includes(extension);
      const isReference = [".md", ".mdx", ".txt"].includes(extension);
      const mayRead =
        entryStats.size <= MAX_FILE_SIZE &&
        (textualExtensions.has(extension) || isManifest);

      files.push({
        path: entryPath,
        relativePath,
        extension,
        size: entryStats.size,
        kind: isManifest
          ? "manifest"
          : isScript
            ? "script"
            : isReference
              ? "reference"
              : "other",
        ...(mayRead ? { content: await readFile(entryPath, "utf8") } : {}),
      });
    }
  }

  await visit(rootPath);
  return files;
}

export async function findCaseMismatch(
  rootPath: string,
  candidatePath: string,
): Promise<string | undefined> {
  const pathFromRoot = relative(rootPath, candidatePath);
  if (!isPathInside(rootPath, candidatePath) || pathFromRoot === "") {
    return undefined;
  }

  let currentPath = rootPath;
  const requestedSegments = pathFromRoot.split(sep);
  const actualSegments: string[] = [];
  let mismatch = false;

  for (const requested of requestedSegments) {
    let entries: string[];
    try {
      entries = await readdir(currentPath);
    } catch {
      return undefined;
    }
    const actual = entries.find(
      (entry) => entry.toLocaleLowerCase() === requested.toLocaleLowerCase(),
    );
    if (actual === undefined) {
      return undefined;
    }
    if (actual !== requested) {
      mismatch = true;
    }
    actualSegments.push(actual);
    currentPath = resolve(currentPath, actual);
  }

  return mismatch ? actualSegments.join("/") : undefined;
}

export function sourceLine(
  content: string,
  pattern: RegExp,
): { evidence: string; index: number; line: number } | undefined {
  pattern.lastIndex = 0;
  const match = pattern.exec(content);
  if (match?.index === undefined) {
    return undefined;
  }
  return {
    evidence: truncateEvidence(match[0]),
    index: match.index,
    line: lineNumberAt(content, match.index),
  };
}

export function pathDirectory(fileOrDirectory: string): string {
  return extname(fileOrDirectory) === ""
    ? fileOrDirectory
    : dirname(fileOrDirectory);
}
