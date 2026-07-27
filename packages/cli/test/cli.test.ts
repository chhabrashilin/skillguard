import { spawn } from "node:child_process";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

interface Execution {
  code: number | null;
  stdout: string;
  stderr: string;
}

function runCli(arguments_: string[]): Promise<Execution> {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(
      process.execPath,
      [resolve("packages/cli/dist/cli.js"), ...arguments_],
      {
        cwd: resolve("."),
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
    expect(listed.stdout).toContain("17 rules");
    expect(explained.code).toBe(0);
    expect(explained.stdout).toContain("Remote content piped to a shell");
  });
});
