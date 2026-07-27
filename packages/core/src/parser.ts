import { basename, dirname, relative, resolve } from "node:path";

import { isMap, parseDocument } from "yaml";

import type {
  ParseIssue,
  SkillMetadata,
  SkillPackage,
  SkillReference,
  SkillScript,
} from "./types.js";
import {
  type InventoryBudget,
  inspectLocalPath,
  inventoryFiles,
  isPathInside,
  lineNumberAt,
  readTextFileBounded,
  toPosixPath,
} from "./utils.js";

const supportedMetadata = new Set([
  "name",
  "description",
  "license",
  "compatibility",
  "allowed-tools",
  "permissions",
  "metadata",
]);

const languageByExtension: Record<string, SkillScript["language"] | undefined> =
  {
    ".sh": "shell",
    ".bash": "shell",
    ".zsh": "shell",
    ".js": "javascript",
    ".mjs": "javascript",
    ".cjs": "javascript",
    ".ts": "typescript",
    ".mts": "typescript",
    ".cts": "typescript",
    ".py": "python",
    ".ps1": "powershell",
  };

function yamlIssueLine(
  issue: { linePos?: Array<{ line: number }> },
  fallback = 1,
): number {
  return issue.linePos?.[0]?.line ?? fallback;
}

function parseFrontmatter(content: string): {
  metadata: SkillMetadata;
  body: string;
  bodyStartLine: number;
  issues: ParseIssue[];
} {
  const normalizedContent = content.replace(/^\uFEFF/u, "");
  const match = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/u.exec(
    normalizedContent,
  );
  const issues: ParseIssue[] = [];
  let raw: Record<string, unknown> = {};

  if (match === null) {
    issues.push({
      kind: "frontmatter",
      message: "SKILL.md must begin with YAML frontmatter delimited by ---.",
      line: 1,
    });
    return {
      metadata: { raw },
      body: normalizedContent,
      bodyStartLine: 1,
      issues,
    };
  }

  const yamlText = match[1] ?? "";
  const document = parseDocument(yamlText, {
    prettyErrors: false,
    uniqueKeys: true,
  });

  for (const error of document.errors) {
    issues.push({
      kind: /unique key|map keys must be unique/iu.test(error.message)
        ? "duplicate-key"
        : "frontmatter",
      message: error.message.replace(/\s+at line.*$/u, ""),
      line: yamlIssueLine(error, 2) + 1,
    });
  }

  if (document.errors.length === 0 && isMap(document.contents)) {
    const value = document.toJS({ maxAliasCount: 20 }) as unknown;
    if (typeof value === "object" && value !== null && !Array.isArray(value)) {
      raw = value as Record<string, unknown>;
    } else {
      issues.push({
        kind: "frontmatter",
        message: "YAML frontmatter must be a mapping.",
        line: 2,
      });
    }
  } else if (document.errors.length === 0) {
    issues.push({
      kind: "frontmatter",
      message: "YAML frontmatter must be a mapping.",
      line: 2,
    });
  }

  for (const key of Object.keys(raw)) {
    if (!supportedMetadata.has(key)) {
      const keyPattern = new RegExp(
        `^\\s*${key.replace(/[\\^$.*+?()[\]{}|]/gu, "\\$&")}\\s*:`,
        "mu",
      );
      const keyMatch = keyPattern.exec(yamlText);
      issues.push({
        kind: "unsupported-key",
        message: `Unsupported metadata key: ${key}`,
        line:
          keyMatch === null ? 2 : lineNumberAt(yamlText, keyMatch.index) + 1,
      });
    }
  }

  const allowedTools = raw["allowed-tools"];
  const bodyStartLine = lineNumberAt(
    normalizedContent,
    match.index + match[0].length,
  );

  return {
    metadata: {
      ...(typeof raw.name === "string" ? { name: raw.name.trim() } : {}),
      ...(typeof raw.description === "string"
        ? { description: raw.description.trim() }
        : {}),
      ...(typeof raw.license === "string"
        ? { license: raw.license.trim() }
        : {}),
      ...(typeof raw.compatibility === "string"
        ? { compatibility: raw.compatibility.trim() }
        : {}),
      ...(Array.isArray(allowedTools)
        ? {
            allowedTools: allowedTools.filter(
              (entry): entry is string => typeof entry === "string",
            ),
          }
        : typeof allowedTools === "string"
          ? { allowedTools: allowedTools.split(/\s+/u).filter(Boolean) }
          : {}),
      ...(typeof raw.permissions === "object" &&
      raw.permissions !== null &&
      !Array.isArray(raw.permissions)
        ? { permissions: raw.permissions as Record<string, unknown> }
        : {}),
      raw,
    },
    body: normalizedContent.slice(match.index + match[0].length),
    bodyStartLine,
    issues,
  };
}

function isExternalReference(reference: string): boolean {
  return (
    reference.startsWith("#") ||
    /^(?:https?:|mailto:|data:|javascript:)/iu.test(reference)
  );
}

function cleanReference(rawReference: string): string {
  const withoutTitle = rawReference.trim().replace(/^<|>$/gu, "");
  try {
    return decodeURIComponent(withoutTitle);
  } catch {
    return withoutTitle;
  }
}

async function extractReferences(
  rootPath: string,
  sourceFile: string,
  sourceContent: string,
  lineOffset: number,
): Promise<SkillReference[]> {
  const references: SkillReference[] = [];
  const linkPattern =
    /!?\[[^\]]*\]\(\s*(<[^>]+>|[^\s)]+)(?:\s+["'][^)]*["'])?\s*\)/gu;

  for (const match of sourceContent.matchAll(linkPattern)) {
    const raw = cleanReference(match[1] ?? "");
    if (raw === "") {
      continue;
    }
    const external = isExternalReference(raw);
    const line = lineOffset + lineNumberAt(sourceContent, match.index ?? 0) - 1;
    if (external) {
      references.push({
        raw,
        sourceFile,
        line,
        external: true,
        exists: true,
        escapesRoot: false,
      });
      continue;
    }

    const withoutFragment = raw.split("#", 1)[0] ?? "";
    const resolvedPath = resolve(dirname(sourceFile), withoutFragment);
    const escapesRoot = !isPathInside(rootPath, resolvedPath);
    let exists = false;
    let caseMismatch: string | undefined;
    if (!escapesRoot) {
      const inspection = await inspectLocalPath(rootPath, resolvedPath);
      exists = inspection.exists;
      caseMismatch = inspection.caseMismatch;
    }

    references.push({
      raw,
      sourceFile,
      line,
      resolvedPath,
      external: false,
      exists,
      escapesRoot,
      ...(caseMismatch === undefined ? {} : { caseMismatch }),
    });
  }

  return references;
}

export async function parseSkillPackage(
  manifestPath: string,
  discoveryRoot: string,
  signal?: AbortSignal,
  excludedDirectories: ReadonlySet<string> = new Set(),
  budget?: InventoryBudget,
): Promise<SkillPackage> {
  const rootPath = dirname(manifestPath);
  const manifestContent = await readTextFileBounded(manifestPath);
  const parsed = parseFrontmatter(manifestContent);
  const files = await inventoryFiles(
    rootPath,
    manifestPath,
    signal,
    excludedDirectories,
    budget,
  );
  const references: SkillReference[] = [];

  references.push(
    ...(await extractReferences(
      rootPath,
      manifestPath,
      parsed.body,
      parsed.bodyStartLine,
    )),
  );

  for (const file of files) {
    if (
      file.kind === "reference" &&
      file.path !== manifestPath &&
      file.content !== undefined
    ) {
      references.push(
        ...(await extractReferences(rootPath, file.path, file.content, 1)),
      );
    }
  }

  const scripts: SkillScript[] = [];
  for (const file of files) {
    const language = languageByExtension[file.extension];
    if (
      file.kind === "script" &&
      language !== undefined &&
      file.content !== undefined
    ) {
      scripts.push({
        path: file.path,
        relativePath: file.relativePath,
        language,
        content: file.content,
      });
    }
  }

  return {
    rootPath,
    manifestPath,
    relativeManifestPath: toPosixPath(relative(discoveryRoot, manifestPath)),
    manifestFileName: basename(manifestPath),
    metadata: parsed.metadata,
    markdownBody: parsed.body,
    manifestContent,
    bodyStartLine: parsed.bodyStartLine,
    files,
    references,
    scripts,
    parseIssues: parsed.issues,
  };
}
