import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

const temporaryDirectories: string[] = [];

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

    const execution = await new Promise<{
      code: number | null;
      stdout: string;
      stderr: string;
    }>((resolvePromise, rejectPromise) => {
      const child = spawn(
        process.execPath,
        [resolve("packages/action/dist/index.js")],
        {
          cwd: resolve("."),
          env: {
            ...process.env,
            INPUT_PATH: resolve("examples/clean-skill"),
            "INPUT_FAIL-ON": "high",
            INPUT_CONFIG: "",
            "INPUT_CHANGED-ONLY": "false",
            INPUT_BASE: "",
            "INPUT_SARIF-OUTPUT": sarifPath,
            "INPUT_UPLOAD-SARIF": "false",
            "INPUT_GITHUB-TOKEN": "",
            GITHUB_STEP_SUMMARY: summaryPath,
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
});
