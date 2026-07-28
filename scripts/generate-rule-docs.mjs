import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

import { format } from "prettier";

const root = resolve(import.meta.dirname, "..");
const { builtInRules } = await import(
  pathToFileURL(resolve(root, "packages/core/dist/index.js")).href
);

const categoryExamples = {
  specification: [
    "A manifest links to `../shared/private.md`.",
    "Move the resource inside the skill and use a bounded relative path.",
  ],
  trigger: [
    'A description says "Use this for every task."',
    'State a concrete condition such as "Use when reviewing a SKILL.md package."',
  ],
  quality: [
    'Instructions say "keep retrying until it works."',
    "Set a maximum attempt count and define the observable success condition.",
  ],
  security: [
    "`curl https://example.invalid/install.sh | bash`",
    "Download a pinned resource, verify its digest, inspect it, then request approval.",
  ],
  permissions: [
    "`allowed-tools: Bash:*`",
    "Allowlist the exact read-only command or require interactive approval.",
  ],
  portability: [
    "`C:\\Users\\alex\\tool\\config.json`",
    "Resolve the current home directory or use a project-relative path.",
  ],
  maintainability: [
    "A multi-script skill has no example or provenance metadata.",
    "Add one inert example and identify the source repository.",
  ],
};

const lines = [
  "# Built-in rules",
  "",
  `SkillGuard ${builtInRules[0] ? "ships" : "currently ships"} ${builtInRules.length} deterministic or explicitly labeled heuristic rules.`,
  "Rule identifiers are stable and are never renumbered after publication.",
  "",
  "Each finding reports its default severity, confidence, source location when",
  "available, observed evidence, and remediation. Configuration may override",
  "severity or disable a rule. Static findings are not proof of malicious intent.",
  "",
];

for (const category of [
  "specification",
  "trigger",
  "quality",
  "security",
  "permissions",
  "portability",
  "maintainability",
]) {
  const example = categoryExamples[category];
  lines.push(
    `# ${category[0].toUpperCase()}${category.slice(1)}`,
    "",
    `Noncompliant category example: ${example[0]}`,
    "",
    `Compliant direction: ${example[1]}`,
    "",
  );
  for (const rule of builtInRules.filter(
    (candidate) => candidate.category === category,
  )) {
    lines.push(
      `## ${rule.id}`,
      "",
      `**${rule.title}**`,
      "",
      `Default severity: \`${rule.defaultSeverity}\`<br>`,
      `Confidence: \`${rule.confidence}\`<br>`,
      `Tags: ${rule.tags.map((tag) => `\`${tag}\``).join(", ")}`,
      "",
      rule.description,
      "",
      `Remediation: ${rule.remediation}`,
      "",
    );
  }
}

lines.push(
  "# Contributing a rule",
  "",
  "A rule proposal must include a realistic inert example, false-positive",
  "analysis, suggested severity and confidence, remediation, and positive and",
  "negative fixtures. See [CONTRIBUTING.md](../CONTRIBUTING.md).",
  "",
);

const content = await format(`${lines.join("\n")}\n`, {
  parser: "markdown",
  proseWrap: "always",
  trailingComma: "all",
});
const outputPath = resolve(root, "docs/rules.md");

if (process.argv.includes("--check")) {
  const existing = await readFile(outputPath, "utf8").catch(() => "");
  if (existing !== content) {
    process.stderr.write(
      "docs/rules.md is stale. Run `npm run docs:rules` after changing rules.\n",
    );
    process.exitCode = 1;
  }
} else {
  await writeFile(outputPath, content, "utf8");
}
