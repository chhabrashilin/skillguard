import { randomUUID } from "node:crypto";
import {
  lstat,
  mkdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";

import * as action from "@actions/core";
import {
  formatReport,
  scan,
  severities,
  severityMeetsThreshold,
  toSarif,
  type ScanResult,
  type Severity,
} from "@skillguard/core";

function escapeHtml(value: string): string {
  return value.replace(
    /[&<>"']/gu,
    (character) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;",
      })[character] ?? character,
  );
}

async function writeOutputFile(path: string, content: string): Promise<void> {
  const outputDirectory = dirname(path);
  const workspace = process.env.GITHUB_WORKSPACE;
  const relativeDirectory =
    workspace === undefined
      ? undefined
      : relative(resolve(workspace), outputDirectory);
  if (
    workspace === undefined ||
    relativeDirectory === undefined ||
    relativeDirectory === ".." ||
    relativeDirectory.startsWith(`..${sep}`) ||
    isAbsolute(relativeDirectory)
  ) {
    await mkdir(outputDirectory, { recursive: true });
  } else {
    let currentDirectory = resolve(workspace);
    for (const segment of relativeDirectory.split(sep).filter(Boolean)) {
      currentDirectory = join(currentDirectory, segment);
      const currentStats = await lstat(currentDirectory).catch(
        (error: NodeJS.ErrnoException) => {
          if (error.code === "ENOENT") {
            return undefined;
          }
          throw error;
        },
      );
      if (currentStats === undefined) {
        await mkdir(currentDirectory);
      } else if (currentStats.isSymbolicLink() || !currentStats.isDirectory()) {
        throw new Error(
          `Refusing SARIF output through a non-directory path: ${currentDirectory}`,
        );
      }
    }
  }
  const existing = await lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") {
      return undefined;
    }
    throw error;
  });
  if (
    existing !== undefined &&
    (existing.isSymbolicLink() || !existing.isFile())
  ) {
    throw new Error(
      `Refusing to replace non-regular SARIF output path: ${path}`,
    );
  }

  const temporaryPath = `${path}.skillguard-${randomUUID()}.tmp`;
  try {
    await writeFile(temporaryPath, content, {
      encoding: "utf8",
      flag: "wx",
      mode: 0o600,
    });
    await rename(temporaryPath, path);
  } finally {
    await rm(temporaryPath, { force: true }).catch(() => undefined);
  }
}

function withPathPrefix(prefix: string, value: string): string {
  if (prefix === "") {
    return value;
  }
  return value === "." ? prefix : `${prefix}/${value}`;
}

async function repositoryRelativeResult(
  result: ScanResult,
  target: string,
): Promise<ScanResult> {
  const workspace = process.env.GITHUB_WORKSPACE;
  if (workspace === undefined) {
    return result;
  }

  try {
    const targetPath = resolve(target);
    const targetStats = await stat(targetPath);
    const targetRoot = targetStats.isDirectory()
      ? targetPath
      : dirname(targetPath);
    const relativeRoot = relative(resolve(workspace), targetRoot);
    if (
      relativeRoot === ".." ||
      relativeRoot.startsWith(`..${sep}`) ||
      isAbsolute(relativeRoot)
    ) {
      return result;
    }
    const prefix = relativeRoot.split(sep).join("/");
    if (prefix === "") {
      return result;
    }

    const rebased = structuredClone(result);
    for (const skill of rebased.skills) {
      skill.skill.rootPath = withPathPrefix(prefix, skill.skill.rootPath);
      skill.skill.manifestPath = withPathPrefix(
        prefix,
        skill.skill.manifestPath,
      );
      for (const finding of skill.findings) {
        if (finding.file !== undefined) {
          finding.file = withPathPrefix(prefix, finding.file);
        }
      }
    }
    return rebased;
  } catch {
    return result;
  }
}

function severityInput(name: string, fallback: Severity): Severity {
  const raw = action.getInput(name).trim().toLocaleLowerCase() || fallback;
  if (!severities.includes(raw as Severity)) {
    throw new Error(`${name} must be one of ${severities.join(", ")}.`);
  }
  return raw as Severity;
}

async function eventBaseSha(): Promise<string | undefined> {
  const eventPath = process.env.GITHUB_EVENT_PATH;
  if (eventPath === undefined) {
    return undefined;
  }
  try {
    const eventStats = await lstat(eventPath);
    if (
      eventStats.isSymbolicLink() ||
      !eventStats.isFile() ||
      eventStats.size > 10 * 1024 * 1024
    ) {
      return undefined;
    }
    const raw = await readFile(eventPath, "utf8");
    const event = JSON.parse(raw) as {
      pull_request?: { base?: { sha?: unknown } };
      before?: unknown;
    };
    const pullRequestBase = event.pull_request?.base?.sha;
    if (typeof pullRequestBase === "string") {
      return pullRequestBase;
    }
    return typeof event.before === "string" && !/^0+$/u.test(event.before)
      ? event.before
      : undefined;
  } catch {
    return undefined;
  }
}

async function uploadSarif(
  sarif: unknown,
  token: string,
  checkoutUri?: string,
): Promise<void> {
  const repository = process.env.GITHUB_REPOSITORY;
  const commitSha = process.env.GITHUB_SHA;
  const gitRef = process.env.GITHUB_REF;
  const apiUrl = process.env.GITHUB_API_URL ?? "https://api.github.com";
  if (
    repository === undefined ||
    commitSha === undefined ||
    gitRef === undefined ||
    !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u.test(repository)
  ) {
    throw new Error("GitHub repository, SHA, or ref context is unavailable.");
  }

  const compressed = gzipSync(Buffer.from(JSON.stringify(sarif))).toString(
    "base64",
  );
  const response = await fetch(
    `${apiUrl}/repos/${repository}/code-scanning/sarifs`,
    {
      method: "POST",
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        "User-Agent": "skillguard-action",
        "X-GitHub-Api-Version": "2022-11-28",
      },
      body: JSON.stringify({
        commit_sha: commitSha,
        ref: gitRef,
        sarif: compressed,
        tool_name: "SkillGuard",
        ...(checkoutUri === undefined ? {} : { checkout_uri: checkoutUri }),
      }),
    },
  );
  if (!response.ok) {
    const responseText = (await response.text()).slice(0, 500);
    throw new Error(
      `GitHub rejected the SARIF upload (${response.status}): ${responseText}`,
    );
  }
}

async function run(): Promise<void> {
  const target = action.getInput("path").trim() || ".";
  const failOn = severityInput("fail-on", "high");
  const config = action.getInput("config").trim();
  const sarifPath = resolve(
    action.getInput("sarif-output").trim() || "skillguard.sarif",
  );
  const changedOnly = action.getBooleanInput("changed-only");
  const explicitBase = action.getInput("base").trim();
  const base = explicitBase || (await eventBaseSha());

  if (changedOnly && base === undefined) {
    action.warning(
      "Changed-only scanning could not identify a base commit; scanning all discovered skills.",
    );
  }

  const result = await repositoryRelativeResult(
    await scan(target, {
      failOn,
      ...(config === "" ? {} : { configPath: config }),
      discoverConfig: false,
      changed: changedOnly && base !== undefined,
      ...(base === undefined ? {} : { changedBase: base }),
    }),
    target,
  );
  const workspace = process.env.GITHUB_WORKSPACE;
  const resolvedWorkspace =
    workspace === undefined ? undefined : resolve(workspace);
  const checkoutUri =
    resolvedWorkspace === undefined
      ? undefined
      : pathToFileURL(
          resolvedWorkspace.endsWith(sep)
            ? resolvedWorkspace
            : `${resolvedWorkspace}${sep}`,
        ).href;
  const sarif = toSarif(result, {
    ...(workspace === undefined ? {} : { sourceRoot: workspace }),
  });
  await writeOutputFile(sarifPath, `${JSON.stringify(sarif, null, 2)}\n`);

  let annotationCount = 0;
  for (const skill of result.skills) {
    for (const finding of skill.findings) {
      if (annotationCount >= 50) {
        continue;
      }
      const properties = {
        title: `${finding.ruleId}: ${finding.title}`,
        ...(finding.file === undefined ? {} : { file: finding.file }),
        ...(finding.startLine === undefined
          ? {}
          : { startLine: finding.startLine }),
        ...(finding.endLine === undefined ? {} : { endLine: finding.endLine }),
      };
      const message = `${finding.message} ${finding.remediation}`;
      if (finding.severity === "critical" || finding.severity === "high") {
        action.error(message, properties);
      } else if (finding.severity === "medium") {
        action.warning(message, properties);
      } else {
        action.notice(message, properties);
      }
      annotationCount += 1;
    }
  }
  if (result.summary.findingCount > annotationCount) {
    action.warning(
      `${result.summary.findingCount - annotationCount} additional findings are available in the SARIF report.`,
    );
  }

  await action.summary
    .addHeading("SkillGuard", 2)
    .addRaw(
      `Scanned ${result.summary.skillCount} skill${result.summary.skillCount === 1 ? "" : "s"} and found ${result.summary.findingCount} issue${result.summary.findingCount === 1 ? "" : "s"}.`,
    )
    .addEOL()
    .addTable([
      [
        { data: "Skill", header: true },
        { data: "Score", header: true },
        { data: "Critical", header: true },
        { data: "High", header: true },
        { data: "Medium", header: true },
      ],
      ...result.skills.map((skill) => [
        escapeHtml(skill.skill.name),
        `${skill.score.value}/100`,
        String(
          skill.findings.filter((finding) => finding.severity === "critical")
            .length,
        ),
        String(
          skill.findings.filter((finding) => finding.severity === "high")
            .length,
        ),
        String(
          skill.findings.filter((finding) => finding.severity === "medium")
            .length,
        ),
      ]),
    ])
    .addRaw(result.disclaimer)
    .write();

  action.setOutput("sarif", sarifPath);
  action.setOutput("findings", String(result.summary.findingCount));
  action.setOutput(
    "score",
    result.skills.length === 1
      ? String(result.skills[0]?.score.value ?? "")
      : "",
  );

  if (action.getBooleanInput("upload-sarif")) {
    const token = action.getInput("github-token");
    if (token === "") {
      action.warning(
        "upload-sarif is enabled but github-token is empty; the SARIF file was generated but not uploaded.",
      );
    } else {
      try {
        await uploadSarif(sarif, token, checkoutUri);
        action.info("Uploaded SkillGuard SARIF to GitHub code scanning.");
      } catch (error) {
        action.warning(
          `SARIF upload failed; the scan result is still available at ${sarifPath}. ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
  }

  const failing = result.skills.some((skill) =>
    skill.findings.some((finding) =>
      severityMeetsThreshold(finding.severity, failOn),
    ),
  );
  if (failing) {
    action.setFailed(
      `SkillGuard found an issue at or above the ${failOn} threshold.`,
    );
  } else {
    action.info(formatReport(result, "pretty", { color: false, score: false }));
  }
}

run().catch((error: unknown) => {
  action.setFailed(error instanceof Error ? error.message : String(error));
});
