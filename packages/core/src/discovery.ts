import { spawn } from "node:child_process";
import { lstat, mkdtemp, readdir, realpath, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";

import { SkillGuardError } from "./errors.js";
import { isPathInside, MAX_FILE_COUNT, toPosixPath } from "./utils.js";

const MAX_CHANGED_PATH_BYTES = 5 * 1024 * 1024;
const REMOTE_CLONE_TIMEOUT_MS = 60_000;

const skippedDirectories = new Set([
  ".git",
  ".hg",
  ".svn",
  "node_modules",
  "vendor",
  "dist",
  "build",
  "coverage",
  "fixtures",
  ".next",
  ".turbo",
  "__pycache__",
]);

export interface ResolvedTarget {
  displayTarget: string;
  localPath: string;
  remote: boolean;
  cleanup(): Promise<void>;
}

function validGitHubSegment(value: string): boolean {
  return (
    value.length > 0 &&
    value.length <= 100 &&
    value !== "." &&
    value !== ".." &&
    /^[A-Za-z0-9_.-]+$/u.test(value)
  );
}

function githubUrl(target: string): string | undefined {
  const shorthand = /^github:([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/u.exec(
    target,
  );
  if (shorthand !== null) {
    if (
      !validGitHubSegment(shorthand[1] ?? "") ||
      !validGitHubSegment(shorthand[2] ?? "")
    ) {
      return undefined;
    }
    return `https://github.com/${shorthand[1]}/${shorthand[2]}.git`;
  }

  try {
    const url = new URL(target);
    if (
      url.protocol !== "https:" ||
      url.hostname.toLocaleLowerCase() !== "github.com" ||
      url.username !== "" ||
      url.password !== ""
    ) {
      return undefined;
    }
    const segments = url.pathname
      .replace(/\.git$/u, "")
      .split("/")
      .filter(Boolean);
    if (
      segments.length !== 2 ||
      segments.some((segment) => !validGitHubSegment(segment))
    ) {
      return undefined;
    }
    return `https://github.com/${segments[0]}/${segments[1]}.git`;
  } catch {
    return undefined;
  }
}

async function runGitClone(
  url: string,
  destination: string,
  signal?: AbortSignal,
): Promise<void> {
  const cloneSignal =
    signal === undefined
      ? AbortSignal.timeout(REMOTE_CLONE_TIMEOUT_MS)
      : AbortSignal.any([signal, AbortSignal.timeout(REMOTE_CLONE_TIMEOUT_MS)]);
  await new Promise<void>((resolvePromise, rejectPromise) => {
    const child = spawn(
      "git",
      [
        "-c",
        "protocol.file.allow=never",
        "-c",
        "protocol.ext.allow=never",
        "-c",
        "protocol.ssh.allow=never",
        "-c",
        "submodule.recurse=false",
        "-c",
        `core.hooksPath=${process.platform === "win32" ? "NUL" : "/dev/null"}`,
        "clone",
        "--depth=1",
        "--no-tags",
        "--single-branch",
        "--",
        url,
        destination,
      ],
      {
        env: {
          PATH: process.env.PATH,
          SystemRoot: process.env.SystemRoot,
          GIT_TERMINAL_PROMPT: "0",
          GIT_CONFIG_NOSYSTEM: "1",
          GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null",
          GIT_LFS_SKIP_SMUDGE: "1",
        },
        shell: false,
        stdio: ["ignore", "ignore", "pipe"],
        signal: cloneSignal,
      },
    );

    let errorOutput = "";
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      if (errorOutput.length < 2_000) {
        errorOutput += chunk.slice(0, 2_000 - errorOutput.length);
      }
    });
    child.once("error", (error) => {
      rejectPromise(
        new SkillGuardError(
          cloneSignal.aborted
            ? "Remote clone was cancelled or exceeded the 60 second timeout."
            : "Unable to start git clone.",
          { cause: error },
        ),
      );
    });
    child.once("exit", (code) => {
      if (code === 0) {
        resolvePromise();
      } else {
        rejectPromise(
          new SkillGuardError(
            `Unable to clone remote target (${code ?? "terminated"}): ${errorOutput.trim() || "git clone failed"}`,
          ),
        );
      }
    });
  });
}

export async function resolveTarget(
  target: string,
  offline = false,
  signal?: AbortSignal,
): Promise<ResolvedTarget> {
  const remoteUrl = githubUrl(target);
  const looksRemote = /^(?:github:|[A-Za-z][A-Za-z0-9+.-]*:\/\/)/u.test(target);

  if (looksRemote) {
    if (remoteUrl === undefined) {
      throw new SkillGuardError(
        "Only github:owner/repository and credential-free https://github.com/owner/repository targets are supported.",
      );
    }
    if (offline) {
      throw new SkillGuardError(
        "Remote targets are unavailable in offline mode.",
      );
    }

    const temporaryRoot = await mkdtemp(join(tmpdir(), "skillguard-"));
    const checkoutPath = join(temporaryRoot, "repository");
    try {
      await runGitClone(remoteUrl, checkoutPath, signal);
    } catch (error) {
      await rm(temporaryRoot, { recursive: true, force: true });
      throw error;
    }

    return {
      displayTarget: target,
      localPath: checkoutPath,
      remote: true,
      cleanup: async () => {
        const canonicalTemporaryRoot = await realpath(temporaryRoot).catch(
          () => temporaryRoot,
        );
        if (
          !canonicalTemporaryRoot.startsWith(
            `${resolve(tmpdir())}${process.platform === "win32" ? "\\" : "/"}`,
          ) ||
          !basename(canonicalTemporaryRoot).startsWith("skillguard-")
        ) {
          throw new SkillGuardError(
            "Refusing to clean an unexpected temporary path.",
          );
        }
        await rm(canonicalTemporaryRoot, { recursive: true, force: true });
      },
    };
  }

  const localPath = resolve(target);
  try {
    const localStats = await lstat(localPath);
    if (localStats.isSymbolicLink()) {
      throw new SkillGuardError(
        `Refusing symbolic-link target: ${target}. Scan the real directory or file explicitly.`,
      );
    }
  } catch (error) {
    if (error instanceof SkillGuardError) {
      throw error;
    }
    throw new SkillGuardError(`Target does not exist: ${target}`, {
      cause: error,
    });
  }

  return {
    displayTarget: target,
    localPath,
    remote: false,
    cleanup: async () => undefined,
  };
}

export async function discoverSkillManifests(
  localTarget: string,
  signal?: AbortSignal,
): Promise<string[]> {
  const targetStats = await lstat(localTarget);
  if (targetStats.isSymbolicLink()) {
    throw new SkillGuardError(
      "Target must not be a symbolic link. Scan the real directory or file explicitly.",
    );
  }
  if (targetStats.isFile()) {
    if (basename(localTarget).toLocaleLowerCase() !== "skill.md") {
      throw new SkillGuardError(
        `Expected a SKILL.md file, received ${basename(localTarget)}.`,
      );
    }
    return [localTarget];
  }
  if (!targetStats.isDirectory()) {
    throw new SkillGuardError("Target must be a directory or SKILL.md file.");
  }

  const canonicalTarget = await realpath(localTarget);
  const manifests: string[] = [];
  let discoveredDirectories = 1;
  let discoveredFiles = 0;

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
          discoveredDirectories += 1;
          if (discoveredDirectories > MAX_FILE_COUNT) {
            throw new SkillGuardError(
              `Target exceeds the ${MAX_FILE_COUNT.toLocaleString()} directory discovery limit.`,
            );
          }
          await visit(entryPath);
        }
      } else if (entry.isFile()) {
        discoveredFiles += 1;
        if (discoveredFiles > MAX_FILE_COUNT) {
          throw new SkillGuardError(
            `Target exceeds the ${MAX_FILE_COUNT.toLocaleString()} file discovery limit.`,
          );
        }
        if (entry.name.toLocaleLowerCase() !== "skill.md") {
          continue;
        }
        const canonicalManifest = await realpath(entryPath);
        if (isPathInside(canonicalTarget, canonicalManifest)) {
          manifests.push(canonicalManifest);
        }
      }
    }
  }

  await visit(localTarget);
  const sortedManifests = manifests.sort((left, right) =>
    left.localeCompare(right),
  );
  const manifestDirectories = new Set<string>();
  for (const manifestPath of sortedManifests) {
    const manifestDirectory = dirname(manifestPath);
    if (manifestDirectories.has(manifestDirectory)) {
      throw new SkillGuardError(
        `Multiple case-insensitive SKILL.md manifests found in ${manifestDirectory}. Keep only the canonical SKILL.md file.`,
      );
    }
    manifestDirectories.add(manifestDirectory);
  }
  return sortedManifests;
}

export async function changedFiles(
  repositoryPath: string,
  base: string,
  signal?: AbortSignal,
): Promise<string[] | undefined> {
  if (
    base.length === 0 ||
    base.length > 256 ||
    base.startsWith("-") ||
    base.includes("..") ||
    !/^[A-Za-z0-9][A-Za-z0-9._/~^@{}-]*$/u.test(base)
  ) {
    throw new SkillGuardError(
      "Changed-scan base must be a safe Git revision name or commit hash.",
    );
  }
  const workingDirectory = (await stat(repositoryPath)).isDirectory()
    ? repositoryPath
    : dirname(repositoryPath);

  return new Promise((resolvePromise) => {
    let exceededOutputLimit = false;
    const child = spawn(
      "git",
      [
        "-c",
        "core.fsmonitor=false",
        "diff",
        "--no-ext-diff",
        "--no-textconv",
        "--relative",
        "--name-only",
        "-z",
        "--diff-filter=ACMRD",
        `${base}...HEAD`,
        "--",
      ],
      {
        cwd: workingDirectory,
        env: {
          PATH: process.env.PATH,
          SystemRoot: process.env.SystemRoot,
          GIT_CONFIG_NOSYSTEM: "1",
          GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null",
          GIT_OPTIONAL_LOCKS: "0",
          GIT_PAGER: "cat",
          GIT_TERMINAL_PROMPT: "0",
        },
        shell: false,
        stdio: ["ignore", "pipe", "ignore"],
        signal,
      },
    );
    let output = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      if (output.length + chunk.length > MAX_CHANGED_PATH_BYTES) {
        exceededOutputLimit = true;
        child.kill();
      } else {
        output += chunk;
      }
    });
    child.once("error", () => resolvePromise(undefined));
    child.once("exit", (code) => {
      resolvePromise(
        code === 0 && !exceededOutputLimit
          ? output.split("\0").filter(Boolean).map(toPosixPath)
          : undefined,
      );
    });
  });
}

export function filterChangedManifests(
  manifests: string[],
  targetRoot: string,
  changed: string[],
): string[] {
  if (changed.length === 0) {
    return [];
  }
  return manifests.filter((manifestPath) => {
    const skillRoot = dirname(manifestPath);
    const rootRelative = toPosixPath(relative(targetRoot, skillRoot));
    const manifestRelative = toPosixPath(relative(targetRoot, manifestPath));
    if (rootRelative === "") {
      return true;
    }
    const configurationAffectsSkill = changed.some((changedPath) => {
      if (
        changedPath !== ".skillguard.yml" &&
        !changedPath.endsWith("/.skillguard.yml")
      ) {
        return false;
      }
      const configurationRoot = changedPath.includes("/")
        ? changedPath.slice(0, changedPath.lastIndexOf("/"))
        : "";
      return (
        configurationRoot === "" ||
        rootRelative === configurationRoot ||
        rootRelative.startsWith(`${configurationRoot}/`)
      );
    });
    if (configurationAffectsSkill) {
      return true;
    }
    return changed.some(
      (changedPath) =>
        changedPath === manifestRelative ||
        changedPath.startsWith(`${rootRelative}/`) ||
        rootRelative.startsWith(`${changedPath}/`),
    );
  });
}
