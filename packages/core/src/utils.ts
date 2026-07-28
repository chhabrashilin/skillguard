import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, readdir, realpath } from "node:fs/promises";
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

export interface InventoryBudget {
  canonicalPaths: Set<string>;
  fileCount: number;
  totalSize: number;
}

export interface LocalPathInspection {
  exists: boolean;
  caseMismatch?: string;
  symbolicLink: boolean;
}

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
  const sanitized = escapeTerminal(redactSecrets(value))
    .replace(/\s+/gu, " ")
    .trim();
  return sanitized.length <= maximum
    ? sanitized
    : `${sanitized.slice(0, maximum - 1)}…`;
}

export function redactSecrets(value: string): string {
  return value
    .replace(
      /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/giu,
      "[private key redacted]",
    )
    .replace(
      /\b(?:github_pat_[A-Za-z0-9_]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|AKIA[A-Z0-9]{16}|sk-[A-Za-z0-9_-]{20,})\b/gu,
      (secret) => `${secret.slice(0, 8)}…[redacted]`,
    )
    .replace(/\b(Bearer)(\s+)[A-Za-z0-9._~+/=-]{12,}/giu, "$1$2[redacted]")
    .replace(
      /\b(api[_-]?key|access[_-]?token|auth[_-]?token|client[_-]?secret|password|secret|token)(\s*[:=]\s*)(["']?)([^\s"'`,;]{8,})\3/giu,
      (_match, key: string, separator: string, quote: string) =>
        `${key}${separator}${quote}[redacted]${quote}`,
    );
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
      .replace(/[\t\n\r]+/gu, " ")
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/gu, "�")
      .replace(/[\u061C\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/gu, "�")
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
  const pathStats = await lstat(filePath);
  if (pathStats.isSymbolicLink() || !pathStats.isFile()) {
    throw new SkillGuardError(
      `Refusing to read ${filePath}: expected a regular file and will not follow symbolic links.`,
    );
  }
  if (pathStats.size > MAX_FILE_SIZE) {
    throw new SkillGuardError(
      `Refusing to read ${filePath}: file exceeds the ${MAX_FILE_SIZE.toLocaleString()} byte limit.`,
    );
  }

  let handle;
  try {
    handle = await open(
      filePath,
      constants.O_RDONLY |
        (process.platform === "win32" ? 0 : (constants.O_NOFOLLOW ?? 0)),
    );
  } catch (error) {
    throw new SkillGuardError(`Unable to open regular file: ${filePath}`, {
      cause: error,
    });
  }

  try {
    const openedStats = await handle.stat();
    if (
      !openedStats.isFile() ||
      openedStats.dev !== pathStats.dev ||
      openedStats.ino !== pathStats.ino
    ) {
      throw new SkillGuardError(
        `Refusing to read ${filePath}: the file changed while it was being opened.`,
      );
    }

    const buffer = Buffer.allocUnsafe(MAX_FILE_SIZE + 1);
    let totalBytes = 0;
    while (totalBytes < buffer.length) {
      const { bytesRead } = await handle.read(
        buffer,
        totalBytes,
        buffer.length - totalBytes,
        totalBytes,
      );
      if (bytesRead === 0) {
        break;
      }
      totalBytes += bytesRead;
    }
    if (totalBytes > MAX_FILE_SIZE) {
      throw new SkillGuardError(
        `Refusing to read ${filePath}: file exceeds the ${MAX_FILE_SIZE.toLocaleString()} byte limit.`,
      );
    }
    return buffer.subarray(0, totalBytes).toString("utf8");
  } finally {
    await handle.close();
  }
}

export async function inventoryFiles(
  rootPath: string,
  manifestPath: string,
  signal?: AbortSignal,
  excludedDirectories: ReadonlySet<string> = new Set(),
  budget?: InventoryBudget,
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
        if (
          !skippedDirectories.has(entry.name) &&
          !excludedDirectories.has(entryPath)
        ) {
          await visit(entryPath);
        }
        continue;
      }
      if (!entry.isFile()) {
        continue;
      }

      const entryStats = await lstat(entryPath);
      if (files.length >= MAX_FILE_COUNT) {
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
      const content = mayRead
        ? await readTextFileBounded(entryPath)
        : undefined;
      const inventoriedSize =
        content === undefined
          ? entryStats.size
          : Buffer.byteLength(content, "utf8");
      totalSize += inventoriedSize;
      if (totalSize > MAX_TOTAL_SIZE) {
        throw new SkillGuardError(
          `Skill at ${rootPath} exceeds scan limits (${MAX_FILE_COUNT.toLocaleString()} files or ${MAX_TOTAL_SIZE.toLocaleString()} bytes).`,
        );
      }
      if (budget !== undefined && !budget.canonicalPaths.has(canonicalEntry)) {
        if (
          budget.fileCount >= MAX_FILE_COUNT ||
          budget.totalSize + inventoriedSize > MAX_TOTAL_SIZE
        ) {
          throw new SkillGuardError(
            `Scan target exceeds global limits (${MAX_FILE_COUNT.toLocaleString()} files or ${MAX_TOTAL_SIZE.toLocaleString()} bytes).`,
          );
        }
        budget.canonicalPaths.add(canonicalEntry);
        budget.fileCount += 1;
        budget.totalSize += inventoriedSize;
      }

      files.push({
        path: entryPath,
        relativePath,
        extension,
        size: inventoriedSize,
        kind: isManifest
          ? "manifest"
          : isScript
            ? "script"
            : isReference
              ? "reference"
              : "other",
        ...(content === undefined ? {} : { content }),
      });
    }
  }

  await visit(rootPath);
  return files;
}

export function createInventoryBudget(): InventoryBudget {
  return {
    canonicalPaths: new Set(),
    fileCount: 0,
    totalSize: 0,
  };
}

export async function inspectLocalPath(
  rootPath: string,
  candidatePath: string,
): Promise<LocalPathInspection> {
  const pathFromRoot = relative(rootPath, candidatePath);
  if (!isPathInside(rootPath, candidatePath) || pathFromRoot === "") {
    return {
      exists: pathFromRoot === "",
      symbolicLink: false,
    };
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
      return { exists: false, symbolicLink: false };
    }
    const actual =
      entries.find((entry) => entry === requested) ??
      entries.find(
        (entry) => entry.toLocaleLowerCase() === requested.toLocaleLowerCase(),
      );
    if (actual === undefined) {
      return { exists: false, symbolicLink: false };
    }
    if (actual !== requested) {
      mismatch = true;
    }
    actualSegments.push(actual);
    currentPath = resolve(currentPath, actual);
    try {
      if ((await lstat(currentPath)).isSymbolicLink()) {
        return { exists: false, symbolicLink: true };
      }
    } catch {
      return { exists: false, symbolicLink: false };
    }
  }

  return {
    exists: true,
    symbolicLink: false,
    ...(mismatch ? { caseMismatch: actualSegments.join("/") } : {}),
  };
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
