import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import process from "node:process";

const repositoryRoot = resolve(import.meta.dirname, "..");
const npmCli =
  process.env.npm_execpath ??
  resolve(dirname(process.execPath), "node_modules/npm/bin/npm-cli.js");

function run(command, arguments_, options = {}) {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(command, arguments_, {
      cwd: options.cwd ?? repositoryRoot,
      env: {
        ...process.env,
        NO_COLOR: "1",
      },
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
    });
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
      if (code === 0) {
        resolvePromise({ stdout, stderr });
      } else {
        rejectPromise(
          new Error(
            `${command} ${arguments_.join(" ")} failed with code ${code}.\n${stderr}`,
          ),
        );
      }
    });
  });
}

const temporaryRoot = await mkdtemp(join(tmpdir(), "skillguard-package-"));

try {
  const packed = await run(process.execPath, [
    npmCli,
    "pack",
    "--workspace",
    "@chhabrashilin/skillguard",
    "--json",
    "--pack-destination",
    temporaryRoot,
  ]);
  const packResult = JSON.parse(packed.stdout);
  const filename = packResult[0]?.filename;
  if (typeof filename !== "string") {
    throw new Error("npm pack did not return a package filename.");
  }
  const tarballPath = join(temporaryRoot, filename);
  const installationRoot = join(temporaryRoot, "install");
  await writeFile(
    join(temporaryRoot, "package.json"),
    '{"name":"skillguard-package-verification","private":true}\n',
    "utf8",
  );
  await run(
    process.execPath,
    [
      npmCli,
      "install",
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
      "--prefix",
      installationRoot,
      tarballPath,
    ],
    { cwd: temporaryRoot },
  );

  const cliPath = join(
    installationRoot,
    "node_modules",
    "@chhabrashilin",
    "skillguard",
    "dist",
    "cli.js",
  );
  const smoke = await run(
    process.execPath,
    [
      cliPath,
      "scan",
      resolve(repositoryRoot, "examples/clean-skill"),
      "--format",
      "json",
    ],
    { cwd: temporaryRoot },
  );
  const result = JSON.parse(smoke.stdout);
  if (result.summary?.findingCount !== 0) {
    throw new Error("Packed CLI smoke scan did not produce the clean result.");
  }
  process.stdout.write(
    `Verified ${filename}: installed package, executable CLI, and clean JSON scan.\n`,
  );
} finally {
  await rm(temporaryRoot, { recursive: true, force: true });
}
