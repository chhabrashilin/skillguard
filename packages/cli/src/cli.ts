#!/usr/bin/env node

import { access, lstat, mkdir, rename, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import process from "node:process";

import {
  SkillGuardError,
  builtInRules,
  createBaseline,
  escapeTerminal,
  findRule,
  formatReport,
  ruleCategories,
  scan,
  severities,
  severityMeetsThreshold,
  TOOL_VERSION,
  type OutputFormat,
  type RuleCategory,
  type Severity,
} from "@skillguard/core";
import { Command, CommanderError, Option } from "commander";

interface ScanCommandOptions {
  format: OutputFormat;
  output?: string;
  severity?: Severity;
  failOn?: Severity;
  ignore?: string[];
  config?: string;
  ignoreLocalConfig: boolean;
  score: boolean;
  offline: boolean;
  changed?: boolean | string;
  baseline?: string;
  verbose: boolean;
  quiet: boolean;
  ruleset?: string;
}

function collect(value: string, previous: string[]): string[] {
  return [...previous, value];
}

function safeDiagnostic(value: string): string {
  return value
    .split(/\r\n|\r|\n/u)
    .map((line) => escapeTerminal(line))
    .join("\n");
}

function severityValue(value: string): Severity {
  const normalized = value.toLocaleLowerCase() as Severity;
  if (!severities.includes(normalized)) {
    throw new SkillGuardError(
      `Severity must be one of ${severities.join(", ")}.`,
    );
  }
  return normalized;
}

function formatValue(value: string): OutputFormat {
  if (value === "pretty" || value === "json" || value === "sarif") {
    return value;
  }
  throw new SkillGuardError("Format must be pretty, json, or sarif.");
}

async function writeOutput(path: string, content: string): Promise<void> {
  const absolutePath = resolve(path);
  await mkdir(dirname(absolutePath), { recursive: true });
  const temporaryPath = `${absolutePath}.skillguard-${process.pid}.tmp`;
  try {
    await writeFile(temporaryPath, content, { encoding: "utf8", mode: 0o600 });
    await rename(temporaryPath, absolutePath);
  } catch (error) {
    await import("node:fs/promises")
      .then(({ rm }) => rm(temporaryPath, { force: true }))
      .catch(() => undefined);
    throw error;
  }
}

function findingsFail(
  result: Awaited<ReturnType<typeof scan>>,
  threshold: Severity,
): boolean {
  return result.skills.some((skill) =>
    skill.findings.some((finding) =>
      severityMeetsThreshold(finding.severity, threshold),
    ),
  );
}

async function runScan(
  target: string,
  options: ScanCommandOptions,
): Promise<void> {
  if (options.ruleset !== undefined && options.ruleset !== "recommended") {
    throw new SkillGuardError(
      "The first release supports only the built-in recommended ruleset. Use --config for rule overrides.",
    );
  }
  if (options.quiet && options.format !== "pretty") {
    throw new SkillGuardError(
      "--quiet is only valid with the pretty output format.",
    );
  }

  const changedBase =
    typeof options.changed === "string" ? options.changed : undefined;
  const result = await scan(target, {
    ...(options.config === undefined ? {} : { configPath: options.config }),
    discoverConfig: !options.ignoreLocalConfig,
    ...(options.severity === undefined ? {} : { severity: options.severity }),
    ...(options.failOn === undefined ? {} : { failOn: options.failOn }),
    ...(options.ignore === undefined ? {} : { ignoreRuleIds: options.ignore }),
    ...(options.baseline === undefined
      ? {}
      : { baselinePath: options.baseline }),
    offline: options.offline,
    changed: options.changed !== undefined && options.changed !== false,
    ...(changedBase === undefined ? {} : { changedBase }),
  });
  const sarifSourceRoot =
    options.format === "sarif" &&
    !/^(?:github:|[A-Za-z][A-Za-z0-9+.-]*:\/\/)/u.test(target)
      ? await lstat(resolve(target)).then((stats) =>
          stats.isDirectory() ? resolve(target) : dirname(resolve(target)),
        )
      : undefined;
  const report = formatReport(result, options.format, {
    score: options.score,
    quiet: options.quiet,
    color: process.stdout.isTTY,
    ...(sarifSourceRoot === undefined ? {} : { sarifSourceRoot }),
  });

  if (options.output === undefined) {
    process.stdout.write(report);
  } else {
    await writeOutput(options.output, report);
  }

  if (findingsFail(result, result.summary.failOn)) {
    process.exitCode = 1;
  }
}

function addScanOptions(command: Command): Command {
  return command
    .addOption(
      new Option("--format <format>", "report format")
        .default("pretty")
        .argParser(formatValue),
    )
    .option("-o, --output <file>", "write the report to a file")
    .addOption(
      new Option("--severity <level>", "minimum reported severity").argParser(
        severityValue,
      ),
    )
    .addOption(
      new Option(
        "--fail-on <level>",
        "exit 1 at or above this severity",
      ).argParser(severityValue),
    )
    .option(
      "--ruleset <name>",
      "ruleset name (currently recommended)",
      "recommended",
    )
    .option(
      "--ignore <rule-id>",
      "ignore a rule ID or wildcard; repeatable",
      collect,
      [],
    )
    .option("--config <path>", "configuration file")
    .option(
      "--ignore-local-config",
      "do not discover configuration inside or above the scan target",
      false,
    )
    .option("--no-score", "hide scoring from pretty output")
    .option("--offline", "reject remote targets", false)
    .option(
      "--changed [base]",
      "scan skills changed since a git base (defaults to HEAD~1)",
    )
    .option("--baseline <path>", "suppress baseline fingerprints")
    .option("--verbose", "include diagnostic detail on failures", false)
    .option("--quiet", "print only the summary", false);
}

const program = new Command();
program
  .name("skillguard")
  .description(
    "Scan, test, and harden AI Agent Skills before they run on your machine.",
  )
  .version(TOOL_VERSION)
  .showHelpAfterError()
  .exitOverride();

addScanOptions(
  program
    .command("scan")
    .description("scan one or more SKILL.md packages")
    .argument(
      "[target]",
      "directory, SKILL.md, GitHub URL, or github:owner/repo",
      ".",
    ),
).action(async (target: string, options: ScanCommandOptions) => {
  await runScan(target, options);
});

program
  .command("rules")
  .description("list built-in rules")
  .option("--category <category>", "filter by category")
  .option("--format <format>", "pretty or json", "pretty")
  .action((options: { category?: string; format: string }) => {
    if (
      options.category !== undefined &&
      !ruleCategories.includes(options.category as RuleCategory)
    ) {
      throw new SkillGuardError(
        `Category must be one of ${ruleCategories.join(", ")}.`,
      );
    }
    const rules = builtInRules.filter(
      (rule) =>
        options.category === undefined || rule.category === options.category,
    );
    if (options.format === "json") {
      process.stdout.write(
        `${JSON.stringify(
          rules.map((rule) => ({
            id: rule.id,
            title: rule.title,
            description: rule.description,
            category: rule.category,
            defaultSeverity: rule.defaultSeverity,
            tags: rule.tags,
            confidence: rule.confidence,
            remediation: rule.remediation,
          })),
          null,
          2,
        )}\n`,
      );
      return;
    }
    if (options.format !== "pretty") {
      throw new SkillGuardError("Rules format must be pretty or json.");
    }
    for (const rule of rules) {
      process.stdout.write(
        `${rule.id}  ${rule.defaultSeverity.toLocaleUpperCase().padEnd(8)} ${rule.title}\n`,
      );
    }
    process.stdout.write(`\n${rules.length} rules\n`);
  });

program
  .command("explain")
  .description("show complete documentation for a rule")
  .argument("<rule-id>", "stable SkillGuard rule ID")
  .action((ruleId: string) => {
    const rule = findRule(ruleId.toLocaleUpperCase());
    if (rule === undefined) {
      throw new SkillGuardError(`Unknown rule: ${ruleId}`);
    }
    process.stdout.write(
      [
        `${rule.id}: ${rule.title}`,
        "",
        `Severity: ${rule.defaultSeverity}`,
        `Category: ${rule.category}`,
        `Confidence: ${rule.confidence}`,
        "",
        rule.description,
        "",
        `Remediation: ${rule.remediation}`,
        "",
        `Documentation: https://github.com/chhabrashilin/skillguard/blob/main/docs/rules.md#${rule.id.toLocaleLowerCase()}`,
        "",
      ].join("\n"),
    );
  });

program
  .command("init")
  .description("create a conservative SkillGuard configuration")
  .option("--github-action", "also add a GitHub Actions workflow", false)
  .option("--force", "replace existing generated files", false)
  .action(async (options: { githubAction: boolean; force: boolean }) => {
    const configPath = resolve(".skillguard.yml");
    const workflowPath = resolve(".github/workflows/skillguard.yml");
    if (!options.force) {
      const configExists = await access(configPath)
        .then(() => true)
        .catch(() => false);
      if (configExists) {
        throw new SkillGuardError(
          ".skillguard.yml already exists; use --force to replace it.",
        );
      }
      const workflowExists =
        options.githubAction &&
        (await access(workflowPath)
          .then(() => true)
          .catch(() => false));
      if (workflowExists) {
        throw new SkillGuardError(
          ".github/workflows/skillguard.yml already exists; use --force to replace it.",
        );
      }
    }
    await writeOutput(
      configPath,
      [
        "version: 1",
        "",
        "extends:",
        "  - recommended",
        "",
        "failOn: high",
        "",
        "rules: {}",
        "",
        "ignore: []",
        "",
      ].join("\n"),
    );
    process.stdout.write("Created .skillguard.yml\n");

    if (options.githubAction) {
      await writeOutput(
        workflowPath,
        [
          "name: SkillGuard",
          "",
          "on:",
          "  pull_request:",
          "  push:",
          "    branches: [main]",
          "",
          "permissions:",
          "  contents: read",
          "  security-events: write",
          "",
          "jobs:",
          "  scan:",
          "    runs-on: ubuntu-latest",
          "    steps:",
          "      - uses: actions/checkout@v4",
          "        with:",
          "          fetch-depth: 0",
          "      - uses: chhabrashilin/skillguard@v1",
          "        with:",
          "          path: .",
          "          fail-on: high",
          "          upload-sarif: true",
          "          github-token: ${{ github.token }}",
          "",
        ].join("\n"),
      );
      process.stdout.write("Created .github/workflows/skillguard.yml\n");
    }
  });

const baseline = program
  .command("baseline")
  .description("manage finding baselines");
baseline
  .command("create")
  .description("record current findings without resolving them")
  .argument("[target]", "scan target", ".")
  .option("-o, --output <file>", "baseline file", ".skillguard-baseline.json")
  .option("--config <path>", "configuration file")
  .option("--offline", "reject remote targets", false)
  .action(
    async (
      target: string,
      options: { output: string; config?: string; offline: boolean },
    ) => {
      const result = await scan(target, {
        ...(options.config === undefined ? {} : { configPath: options.config }),
        offline: options.offline,
      });
      const generated = createBaseline(result);
      await writeOutput(
        options.output,
        `${JSON.stringify(generated, null, 2)}\n`,
      );
      process.stdout.write(
        `Recorded ${generated.fingerprints.length} existing finding${generated.fingerprints.length === 1 ? "" : "s"} in ${escapeTerminal(options.output)}.\nBaselines suppress findings; they do not resolve risk.\n`,
      );
    },
  );

async function main(): Promise<void> {
  try {
    await program.parseAsync(process.argv);
  } catch (error) {
    if (error instanceof CommanderError) {
      if (
        error.code === "commander.helpDisplayed" ||
        error.code === "commander.version"
      ) {
        process.exitCode = 0;
        return;
      }
      process.stderr.write(`skillguard: ${safeDiagnostic(error.message)}\n`);
      process.exitCode = 2;
      return;
    }
    const message =
      error instanceof Error
        ? error.message
        : "An unknown scan error occurred.";
    process.stderr.write(`skillguard: ${safeDiagnostic(message)}\n`);
    if (
      process.argv.includes("--verbose") &&
      error instanceof Error &&
      error.stack !== undefined
    ) {
      process.stderr.write(`${safeDiagnostic(error.stack)}\n`);
    }
    process.exitCode = 2;
  }
}

await main();
