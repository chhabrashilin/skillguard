import { spawn } from "node:child_process";
import { resolve } from "node:path";
import process from "node:process";

const repositoryRoot = resolve(import.meta.dirname, "..");
const cliPath = resolve(repositoryRoot, "packages/cli/dist/cli.js");

const execution = await new Promise((resolvePromise, rejectPromise) => {
  const child = spawn(
    process.execPath,
    [
      cliPath,
      "scan",
      resolve(repositoryRoot, "examples/vulnerable-skill"),
      "--format",
      "sarif",
      "--fail-on",
      "critical",
    ],
    {
      cwd: repositoryRoot,
      env: {
        ...process.env,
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
  child.stdout.on("data", (chunk) => {
    stdout += chunk;
  });
  child.stderr.on("data", (chunk) => {
    stderr += chunk;
  });
  child.once("error", rejectPromise);
  child.once("exit", (code) => {
    resolvePromise({ code, stdout, stderr });
  });
});

if (execution.code !== 1 || execution.stderr !== "") {
  throw new Error(
    `SARIF smoke scan returned an unexpected result (exit ${execution.code}).\n${execution.stderr}`,
  );
}

const sarif = JSON.parse(execution.stdout);
const run = sarif.runs?.[0];
if (
  sarif.version !== "2.1.0" ||
  !Array.isArray(sarif.runs) ||
  sarif.runs.length !== 1 ||
  !Array.isArray(run?.tool?.driver?.rules) ||
  run.tool.driver.rules.length === 0 ||
  !Array.isArray(run.results) ||
  run.results.length === 0
) {
  throw new Error("Bundled CLI did not produce the expected SARIF structure.");
}

for (const result of run.results) {
  if (
    typeof result.ruleId !== "string" ||
    !/^SG-[A-Z]+-\d{3}$/u.test(result.ruleId) ||
    typeof result.message?.text !== "string" ||
    !/^[a-f0-9]{64}$/u.test(
      result.partialFingerprints?.primaryLocationLineHash ?? "",
    )
  ) {
    throw new Error("SARIF result metadata or fingerprints are invalid.");
  }
  const uri = result.locations?.[0]?.physicalLocation?.artifactLocation?.uri;
  const startLine = result.locations?.[0]?.physicalLocation?.region?.startLine;
  if (
    typeof uri !== "string" ||
    uri === "" ||
    uri.includes("\\") ||
    /^[A-Za-z][A-Za-z0-9+.-]*:/u.test(uri) ||
    !Number.isInteger(startLine) ||
    startLine < 1
  ) {
    throw new Error("SARIF locations must be relative POSIX paths with lines.");
  }
}

process.stdout.write(
  `Verified bundled CLI SARIF with ${run.results.length} findings.\n`,
);
