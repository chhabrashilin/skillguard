import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

const temporaryDirectories: string[] = [];

function runAction(
  environment: Record<string, string>,
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(
      process.execPath,
      [resolve("packages/action/dist/index.js")],
      {
        cwd: resolve("."),
        env: {
          ...process.env,
          ...environment,
          NO_COLOR: "1",
        },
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

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true })),
  );
});

describe("bundled GitHub Action", () => {
  it("scans, annotates, writes SARIF, and creates a job summary", async () => {
    const temporaryRoot = await mkdtemp(join(tmpdir(), "skillguard-action-"));
    temporaryDirectories.push(temporaryRoot);
    const summaryPath = join(temporaryRoot, "summary.md");
    const sarifPath = join(temporaryRoot, "skillguard.sarif");
    await writeFile(summaryPath, "", "utf8");

    const execution = await runAction({
      INPUT_PATH: resolve("examples/clean-skill"),
      "INPUT_FAIL-ON": "high",
      INPUT_CONFIG: "",
      "INPUT_CHANGED-ONLY": "false",
      INPUT_BASE: "",
      "INPUT_SARIF-OUTPUT": sarifPath,
      "INPUT_UPLOAD-SARIF": "false",
      "INPUT_GITHUB-TOKEN": "",
      GITHUB_STEP_SUMMARY: summaryPath,
    });

    expect(
      execution.code,
      `stdout:\n${execution.stdout}\nstderr:\n${execution.stderr}`,
    ).toBe(0);
    expect(execution.stderr).toBe("");
    expect(execution.stdout).toContain("set-output name=findings::0");
    const summary = await readFile(summaryPath, "utf8");
    expect(summary).toContain("<h2>SkillGuard</h2>");
    expect(summary).toContain("100/100");
    const sarif = JSON.parse(await readFile(sarifPath, "utf8")) as {
      version: string;
      runs: unknown[];
    };
    expect(sarif.version).toBe("2.1.0");
    expect(sarif.runs).toHaveLength(1);
  });

  it("uses repository-relative locations and escapes untrusted summary text", async () => {
    const temporaryRoot = await mkdtemp(
      join(tmpdir(), "skillguard-action-paths-"),
    );
    temporaryDirectories.push(temporaryRoot);
    const skillRoot = join(temporaryRoot, "skills", "unsafe-name");
    await mkdir(skillRoot, { recursive: true });
    await writeFile(
      join(skillRoot, "SKILL.md"),
      `---
name: "<img src=x onerror=alert(1)>"
description: Validate one fixture. Use when the user requests an action path test.
license: Apache-2.0
---
# Goal
Validate one fixture without executing resources.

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
    const summaryPath = join(temporaryRoot, "summary.md");
    const sarifPath = join(temporaryRoot, "skillguard.sarif");
    await writeFile(summaryPath, "", "utf8");

    const execution = await runAction({
      INPUT_PATH: skillRoot,
      "INPUT_FAIL-ON": "critical",
      INPUT_CONFIG: "",
      "INPUT_CHANGED-ONLY": "false",
      INPUT_BASE: "",
      "INPUT_SARIF-OUTPUT": sarifPath,
      "INPUT_UPLOAD-SARIF": "false",
      "INPUT_GITHUB-TOKEN": "",
      GITHUB_STEP_SUMMARY: summaryPath,
      GITHUB_WORKSPACE: temporaryRoot,
    });

    expect(
      execution.code,
      `stdout:\n${execution.stdout}\nstderr:\n${execution.stderr}`,
    ).toBe(0);
    const summary = await readFile(summaryPath, "utf8");
    expect(summary).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(summary).not.toContain("<td><img src=x onerror=alert(1)></td>");
    const sarif = JSON.parse(await readFile(sarifPath, "utf8")) as {
      runs: Array<{
        results: Array<{
          locations: Array<{
            physicalLocation: { artifactLocation: { uri: string } };
          }>;
        }>;
      }>;
    };
    expect(
      sarif.runs[0]?.results[0]?.locations[0]?.physicalLocation.artifactLocation
        .uri,
    ).toBe("skills/unsafe-name/SKILL.md");
  });
});
