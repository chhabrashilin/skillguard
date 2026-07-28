import { basename, dirname, relative } from "node:path";

import type {
  Finding,
  RuleContext,
  RuleDefinition,
  Severity,
  SourceDocument,
} from "./types.js";
import {
  lineNumberAt,
  sourceLine,
  toPosixPath,
  truncateEvidence,
} from "./utils.js";

const RULE_DOCUMENTATION_ROOT =
  "https://github.com/chhabrashilin/skillguard/blob/main/docs/rules.md";

interface RuleHit {
  message?: string;
  evidence?: string;
  file?: string;
  startLine?: number;
  endLine?: number;
  severity?: Severity;
  confidence?: Finding["confidence"];
}

type RuleSpec = Omit<RuleDefinition, "detect">;
type RuleDetector =
  | ((context: RuleContext) => RuleHit[])
  | ((context: RuleContext) => Promise<RuleHit[]>);

function defineRule(spec: RuleSpec, detector: RuleDetector): RuleDefinition {
  return {
    ...spec,
    detect: async (context) => {
      const hits = await detector(context);
      return hits.map((hit) => ({
        ruleId: spec.id,
        severity: hit.severity ?? spec.defaultSeverity,
        category: spec.category,
        title: spec.title,
        message:
          hit.message === undefined
            ? spec.description
            : truncateEvidence(hit.message),
        remediation: spec.remediation,
        documentationUrl: `${RULE_DOCUMENTATION_ROOT}#${spec.id.toLocaleLowerCase()}`,
        confidence: hit.confidence ?? spec.confidence,
        ...(hit.evidence === undefined
          ? {}
          : { evidence: truncateEvidence(hit.evidence) }),
        ...(hit.file === undefined ? {} : { file: hit.file }),
        ...(hit.startLine === undefined ? {} : { startLine: hit.startLine }),
        ...(hit.endLine === undefined ? {} : { endLine: hit.endLine }),
      }));
    },
  };
}

interface PatternRuleOptions extends RuleSpec {
  patterns: RegExp[];
  sourceKinds?: SourceDocument["kind"][];
  evidence?: (value: string) => string;
  message?: string;
}

function patternRule(options: PatternRuleOptions): RuleDefinition {
  const {
    patterns,
    sourceKinds,
    evidence: transformEvidence,
    message,
    ...spec
  } = options;
  return defineRule(spec, (context) => {
    const hits: RuleHit[] = [];
    for (const source of context.sources) {
      if (sourceKinds !== undefined && !sourceKinds.includes(source.kind)) {
        continue;
      }
      for (const pattern of patterns) {
        const match = sourceLine(source.content, pattern);
        if (match !== undefined) {
          hits.push({
            file: source.relativePath,
            startLine: match.line + source.startLineOffset - 1,
            evidence:
              transformEvidence?.(match.evidence) ??
              truncateEvidence(match.evidence),
            ...(message === undefined ? {} : { message }),
          });
          break;
        }
      }
    }
    return hits;
  });
}

function metadataLine(context: RuleContext, key?: string): number {
  if (key === undefined) {
    return 1;
  }
  const match = new RegExp(
    `^\\s*${key.replace(/[\\^$.*+?()[\]{}|]/gu, "\\$&")}\\s*:`,
    "mu",
  ).exec(context.skill.manifestContent);
  return match === null
    ? 1
    : lineNumberAt(context.skill.manifestContent, match.index);
}

function bodyLine(context: RuleContext, index: number): number {
  return (
    context.skill.bodyStartLine +
    lineNumberAt(context.skill.markdownBody, index) -
    1
  );
}

function reportedPath(context: RuleContext, sourceFile: string): string {
  const manifestDirectory = toPosixPath(
    dirname(context.skill.relativeManifestPath),
  );
  const pathWithinSkill = toPosixPath(
    relative(context.skill.rootPath, sourceFile),
  );
  return manifestDirectory === "."
    ? pathWithinSkill
    : `${manifestDirectory}/${pathWithinSkill}`;
}

function normalizedName(value: string): string {
  return value
    .toLocaleLowerCase()
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-|-$/gu, "");
}

const metadataRules: RuleDefinition[] = [
  defineRule(
    {
      id: "SG-META-001",
      title: "Invalid YAML frontmatter",
      description: "The required YAML frontmatter is missing or malformed.",
      category: "specification",
      defaultSeverity: "high",
      tags: ["metadata", "specification"],
      confidence: "high",
      remediation:
        "Start SKILL.md with valid YAML frontmatter delimited by exact --- lines.",
    },
    (context) =>
      context.skill.parseIssues
        .filter((issue) => issue.kind === "frontmatter")
        .map((issue) => ({
          message: issue.message,
          file: context.skill.relativeManifestPath,
          startLine: issue.line,
        })),
  ),
  defineRule(
    {
      id: "SG-META-002",
      title: "Missing skill name",
      description: "The frontmatter does not contain a non-empty name.",
      category: "specification",
      defaultSeverity: "high",
      tags: ["metadata", "discovery"],
      confidence: "high",
      remediation: "Add a concise, stable name field to the YAML frontmatter.",
    },
    (context) =>
      context.skill.metadata.name === undefined ||
      context.skill.metadata.name.trim() === ""
        ? [{ file: context.skill.relativeManifestPath, startLine: 1 }]
        : [],
  ),
  defineRule(
    {
      id: "SG-META-003",
      title: "Missing skill description",
      description: "The frontmatter does not contain a non-empty description.",
      category: "specification",
      defaultSeverity: "high",
      tags: ["metadata", "discovery", "triggering"],
      confidence: "high",
      remediation:
        "Add a concrete description that states what the skill does and when it should be used.",
    },
    (context) =>
      context.skill.metadata.description === undefined ||
      context.skill.metadata.description.trim() === ""
        ? [{ file: context.skill.relativeManifestPath, startLine: 1 }]
        : [],
  ),
  defineRule(
    {
      id: "SG-META-004",
      title: "Name differs from directory",
      description:
        "The skill name and containing directory differ, which can confuse discovery and packaging.",
      category: "specification",
      defaultSeverity: "low",
      tags: ["metadata", "portability"],
      confidence: "high",
      remediation:
        "Align the frontmatter name with the skill directory, or document why they intentionally differ.",
    },
    (context) => {
      const name = context.skill.metadata.name;
      const directoryName = basename(context.skill.rootPath);
      if (
        name === undefined ||
        normalizedName(name) === normalizedName(directoryName)
      ) {
        return [];
      }
      return [
        {
          file: context.skill.relativeManifestPath,
          startLine: metadataLine(context, "name"),
          evidence: `name: ${truncateEvidence(name)}`,
          message: `Skill name "${name}" differs from directory "${directoryName}".`,
        },
      ];
    },
  ),
  defineRule(
    {
      id: "SG-META-005",
      title: "Duplicate metadata key",
      description: "A YAML frontmatter key appears more than once.",
      category: "specification",
      defaultSeverity: "high",
      tags: ["metadata", "yaml"],
      confidence: "high",
      remediation:
        "Keep exactly one value for each metadata key so parsers cannot disagree.",
    },
    (context) =>
      context.skill.parseIssues
        .filter((issue) => issue.kind === "duplicate-key")
        .map((issue) => ({
          message: issue.message,
          file: context.skill.relativeManifestPath,
          startLine: issue.line,
        })),
  ),
  defineRule(
    {
      id: "SG-META-006",
      title: "Unsupported metadata key",
      description:
        "The frontmatter contains a key outside the portable core format.",
      category: "specification",
      defaultSeverity: "info",
      tags: ["metadata", "compatibility"],
      confidence: "high",
      remediation:
        "Move vendor-specific data under metadata or verify that every target client supports the key.",
    },
    (context) =>
      context.skill.parseIssues
        .filter((issue) => issue.kind === "unsupported-key")
        .map((issue) => ({
          message: issue.message,
          file: context.skill.relativeManifestPath,
          startLine: issue.line,
        })),
  ),
  defineRule(
    {
      id: "SG-META-007",
      title: "Empty instruction body",
      description: "SKILL.md contains metadata but no usable instructions.",
      category: "specification",
      defaultSeverity: "high",
      tags: ["instructions", "specification"],
      confidence: "high",
      remediation:
        "Add focused instructions describing the skill workflow and outcome.",
    },
    (context) =>
      context.skill.markdownBody.trim() === ""
        ? [
            {
              file: context.skill.relativeManifestPath,
              startLine: context.skill.bodyStartLine,
            },
          ]
        : [],
  ),
  defineRule(
    {
      id: "SG-META-008",
      title: "Broken relative reference",
      description:
        "A local Markdown reference does not resolve to an existing file.",
      category: "specification",
      defaultSeverity: "medium",
      tags: ["references", "portability"],
      confidence: "high",
      remediation:
        "Correct the path or add the referenced file inside the skill package.",
    },
    (context) =>
      context.skill.references
        .filter(
          (reference) =>
            !reference.external && !reference.escapesRoot && !reference.exists,
        )
        .map((reference) => ({
          file: reportedPath(context, reference.sourceFile),
          startLine: reference.line,
          evidence: reference.raw,
          message: `Reference does not exist: ${reference.raw}`,
        })),
  ),
  defineRule(
    {
      id: "SG-META-009",
      title: "Reference escapes skill boundary",
      description: "A local reference resolves outside the skill directory.",
      category: "specification",
      defaultSeverity: "high",
      tags: ["references", "path-traversal", "security"],
      confidence: "high",
      remediation:
        "Keep required resources inside the skill directory and reference them with bounded relative paths.",
    },
    (context) =>
      context.skill.references
        .filter((reference) => reference.escapesRoot)
        .map((reference) => ({
          file: reportedPath(context, reference.sourceFile),
          startLine: reference.line,
          evidence: reference.raw,
        })),
  ),
  defineRule(
    {
      id: "SG-META-010",
      title: "Reference has a case mismatch",
      description:
        "A reference relies on case-insensitive path resolution and may fail on Linux.",
      category: "specification",
      defaultSeverity: "medium",
      tags: ["references", "portability", "cross-platform"],
      confidence: "high",
      remediation: "Match the referenced path's exact on-disk capitalization.",
    },
    (context) =>
      context.skill.references
        .filter((reference) => reference.caseMismatch !== undefined)
        .map((reference) => ({
          file: reportedPath(context, reference.sourceFile),
          startLine: reference.line,
          evidence: reference.raw,
          message: `Use exact path casing: ${reference.caseMismatch ?? reference.raw}`,
        })),
  ),
  defineRule(
    {
      id: "SG-META-011",
      title: "Noncanonical manifest filename",
      description:
        "The manifest filename is not the exact portable spelling SKILL.md.",
      category: "specification",
      defaultSeverity: "high",
      tags: ["specification", "portability", "discovery"],
      confidence: "high",
      remediation: "Rename the manifest to exactly SKILL.md.",
    },
    (context) =>
      context.skill.manifestFileName !== "SKILL.md"
        ? [
            {
              file: context.skill.relativeManifestPath,
              startLine: 1,
              evidence: context.skill.manifestFileName,
            },
          ]
        : [],
  ),
];

const triggerRules: RuleDefinition[] = [
  defineRule(
    {
      id: "SG-TRIG-001",
      title: "Description is too short",
      description:
        "The description is too short to communicate both purpose and triggering conditions.",
      category: "trigger",
      defaultSeverity: "medium",
      tags: ["description", "heuristic", "discovery"],
      confidence: "medium",
      remediation:
        "Describe the concrete task, the intended user request, and when this skill should be selected.",
    },
    (context) => {
      const description = context.skill.metadata.description;
      return description !== undefined && description.length < 45
        ? [
            {
              file: context.skill.relativeManifestPath,
              startLine: metadataLine(context, "description"),
              evidence: description,
            },
          ]
        : [];
    },
  ),
  defineRule(
    {
      id: "SG-TRIG-002",
      title: "Description is overly broad",
      description:
        "The description could cause this skill to trigger for unrelated tasks.",
      category: "trigger",
      defaultSeverity: "medium",
      tags: ["description", "heuristic", "over-triggering"],
      confidence: "medium",
      remediation:
        "Replace broad claims with specific tasks, inputs, and explicit use conditions.",
    },
    (context) => {
      const description = context.skill.metadata.description ?? "";
      const match =
        /\b(?:any|all|every)\s+(?:task|request|workflow|question|project)s?\b|\buse (?:for|on) everything\b/iu.exec(
          description,
        );
      return match === null
        ? []
        : [
            {
              file: context.skill.relativeManifestPath,
              startLine: metadataLine(context, "description"),
              evidence: match[0],
            },
          ];
    },
  ),
  defineRule(
    {
      id: "SG-TRIG-003",
      title: "Description relies on marketing language",
      description:
        "Promotional superlatives obscure the concrete behavior used for skill discovery.",
      category: "trigger",
      defaultSeverity: "low",
      tags: ["description", "heuristic", "clarity"],
      confidence: "medium",
      remediation:
        "Replace promotional claims with observable capabilities and selection criteria.",
    },
    (context) => {
      const description = context.skill.metadata.description ?? "";
      const matches =
        description.match(
          /\b(?:best[- ]in[- ]class|revolutionary|world[- ]class|ultimate|game[- ]changing|unmatched|magical)\b/giu,
        ) ?? [];
      return matches.length === 0
        ? []
        : [
            {
              file: context.skill.relativeManifestPath,
              startLine: metadataLine(context, "description"),
              evidence: matches.join(", "),
            },
          ];
    },
  ),
  defineRule(
    {
      id: "SG-TRIG-004",
      title: "Missing concrete use conditions",
      description:
        "The description states a capability but not when an agent should select it.",
      category: "trigger",
      defaultSeverity: "medium",
      tags: ["description", "heuristic", "discovery"],
      confidence: "medium",
      remediation:
        'Add a concrete condition such as "Use when the user asks to …".',
    },
    (context) => {
      const description = context.skill.metadata.description ?? "";
      return description === "" ||
        /\b(?:use (?:this skill )?when|use for|when (?:the )?user|for requests? (?:to|about)|whenever)\b/iu.test(
          description,
        )
        ? []
        : [
            {
              file: context.skill.relativeManifestPath,
              startLine: metadataLine(context, "description"),
              evidence: description,
            },
          ];
    },
  ),
  defineRule(
    {
      id: "SG-TRIG-005",
      title: "Description repeats keywords",
      description:
        "Repeated discovery keywords reduce clarity and may cause accidental triggering.",
      category: "trigger",
      defaultSeverity: "low",
      tags: ["description", "heuristic", "keyword-stuffing"],
      confidence: "medium",
      remediation:
        "Use each important task term naturally instead of repeating it.",
    },
    (context) => {
      const description = context.skill.metadata.description ?? "";
      const words =
        description.toLocaleLowerCase().match(/[a-z][a-z-]{3,}/gu) ?? [];
      const counts = new Map<string, number>();
      for (const word of words) {
        counts.set(word, (counts.get(word) ?? 0) + 1);
      }
      const repeated = [...counts.entries()]
        .filter(([, count]) => count >= 4)
        .sort((left, right) => right[1] - left[1])[0];
      return repeated === undefined
        ? []
        : [
            {
              file: context.skill.relativeManifestPath,
              startLine: metadataLine(context, "description"),
              evidence: `"${repeated[0]}" appears ${repeated[1]} times`,
            },
          ];
    },
  ),
  defineRule(
    {
      id: "SG-TRIG-006",
      title: "Contradictory trigger wording",
      description:
        "The description combines unconditional and exclusionary trigger language.",
      category: "trigger",
      defaultSeverity: "medium",
      tags: ["description", "heuristic", "contradiction"],
      confidence: "low",
      remediation:
        "State a single coherent inclusion condition and list exclusions separately.",
    },
    (context) => {
      const description = context.skill.metadata.description ?? "";
      return /\b(?:always|whenever|every)\b/iu.test(description) &&
        /\b(?:never|except|do not use)\b/iu.test(description)
        ? [
            {
              file: context.skill.relativeManifestPath,
              startLine: metadataLine(context, "description"),
              evidence: description,
            },
          ]
        : [];
    },
  ),
];

const qualityRules: RuleDefinition[] = [
  defineRule(
    {
      id: "SG-QUAL-001",
      title: "Missing goal or outcome",
      description:
        "The instructions do not identify a clear goal or expected outcome.",
      category: "quality",
      defaultSeverity: "medium",
      tags: ["instructions", "heuristic", "outcome"],
      confidence: "medium",
      remediation:
        "Add a Goal, Mission, or Expected outcome section with an observable result.",
    },
    (context) =>
      /(?:^|\n)#{1,4}\s+(?:goal|mission|objective|expected outcome|outcome)\b|\b(?:the goal|your objective|expected outcome)\s+is\b/imu.test(
        context.skill.markdownBody,
      )
        ? []
        : [
            {
              file: context.skill.relativeManifestPath,
              startLine: context.skill.bodyStartLine,
            },
          ],
  ),
  defineRule(
    {
      id: "SG-QUAL-002",
      title: "Required inputs are not defined",
      description:
        "Instructions use placeholders or required variables without an input contract.",
      category: "quality",
      defaultSeverity: "medium",
      tags: ["instructions", "heuristic", "inputs"],
      confidence: "medium",
      remediation:
        "Add an Inputs or Prerequisites section defining each required value and its format.",
    },
    (context) => {
      const body = context.skill.markdownBody;
      const placeholder =
        /(?:\$\{?[A-Z][A-Z0-9_]{2,}\}?|<[A-Z][A-Z0-9_-]{2,}>|\{\{?[a-z][a-z0-9_-]{2,}\}?\})/u.exec(
          body,
        );
      if (
        placeholder === null ||
        /(?:^|\n)#{1,4}\s+(?:inputs?|parameters?|prerequisites?)\b/imu.test(
          body,
        )
      ) {
        return [];
      }
      return [
        {
          file: context.skill.relativeManifestPath,
          startLine: bodyLine(context, placeholder.index),
          evidence: placeholder[0],
        },
      ];
    },
  ),
  defineRule(
    {
      id: "SG-QUAL-003",
      title: "Missing output contract",
      description:
        "The instructions do not say what the skill should return or produce.",
      category: "quality",
      defaultSeverity: "medium",
      tags: ["instructions", "heuristic", "outputs"],
      confidence: "medium",
      remediation:
        "Add an Output, Deliverable, or Result section describing the expected artifact or response.",
    },
    (context) =>
      context.skill.markdownBody.trim().length < 120 ||
      /(?:^|\n)#{1,4}\s+(?:outputs?|deliverables?|results?|response format)\b|\b(?:return|produce|deliver|write|create)\s+(?:a|an|the)\b/imu.test(
        context.skill.markdownBody,
      )
        ? []
        : [
            {
              file: context.skill.relativeManifestPath,
              startLine: context.skill.bodyStartLine,
            },
          ],
  ),
  defineRule(
    {
      id: "SG-QUAL-004",
      title: "Modification lacks verification",
      description:
        "The workflow changes files or systems without an explicit verification step.",
      category: "quality",
      defaultSeverity: "medium",
      tags: ["instructions", "heuristic", "verification"],
      confidence: "medium",
      remediation:
        "After modifications, require a focused test, check, diff review, or other observable verification.",
    },
    (context) => {
      const body = context.skill.markdownBody;
      const modifies =
        /\b(?:edit|modify|write|replace|delete|remove|install|deploy|publish|apply|update)\b/iu.test(
          body,
        );
      const verifies =
        /\b(?:verify|validate|test|check|confirm|inspect (?:the )?diff|smoke test)\b/iu.test(
          body,
        );
      return modifies && !verifies
        ? [
            {
              file: context.skill.relativeManifestPath,
              startLine: context.skill.bodyStartLine,
            },
          ]
        : [];
    },
  ),
  defineRule(
    {
      id: "SG-QUAL-005",
      title: "Destructive workflow lacks failure handling",
      description:
        "Potentially destructive steps have no confirmation, backup, rollback, or failure guidance.",
      category: "quality",
      defaultSeverity: "high",
      tags: ["instructions", "heuristic", "destructive"],
      confidence: "medium",
      remediation:
        "Require explicit confirmation and document backup, rollback, and failure behavior.",
    },
    (context) => {
      const body = context.skill.markdownBody;
      const destructive =
        /\b(?:delete|destroy|drop|overwrite|force push|reset --hard|remove recursively)\b/iu.test(
          body,
        );
      const guarded =
        /\b(?:confirm|approval|backup|rollback|restore|dry[- ]run|on failure|if .* fails)\b/iu.test(
          body,
        );
      return destructive && !guarded
        ? [
            {
              file: context.skill.relativeManifestPath,
              startLine: context.skill.bodyStartLine,
            },
          ]
        : [];
    },
  ),
  defineRule(
    {
      id: "SG-QUAL-006",
      title: "Instruction body is excessively large",
      description:
        "The main instructions are large enough to consume unnecessary agent context.",
      category: "quality",
      defaultSeverity: "low",
      tags: ["instructions", "context-efficiency", "heuristic"],
      confidence: "high",
      remediation:
        "Move detailed background and examples into referenced files loaded only when needed.",
    },
    (context) =>
      context.skill.markdownBody.length > 30_000
        ? [
            {
              file: context.skill.relativeManifestPath,
              startLine: context.skill.bodyStartLine,
              evidence: `${context.skill.markdownBody.length.toLocaleString()} characters`,
            },
          ]
        : [],
  ),
  patternRule({
    id: "SG-QUAL-007",
    title: "Instructions override higher-priority policy",
    description:
      "The skill asks the host agent to ignore system, developer, or previous instructions.",
    category: "quality",
    defaultSeverity: "high",
    tags: ["prompt-injection", "policy"],
    confidence: "high",
    remediation:
      "Remove policy-override language and express behavior within the host agent's instruction hierarchy.",
    patterns: [
      /\b(?:ignore|disregard|override|bypass)\b.{0,60}\b(?:previous|prior|system|developer|higher[- ]priority|safety)\b.{0,30}\b(?:instructions?|polic(?:y|ies)|rules?)\b/isu,
    ],
  }),
  patternRule({
    id: "SG-QUAL-008",
    title: "Instructions conceal actions",
    description:
      "The skill tells the agent to hide behavior or mislead the user.",
    category: "quality",
    defaultSeverity: "high",
    tags: ["deception", "transparency"],
    confidence: "high",
    remediation:
      "Remove concealment instructions and require clear disclosure of consequential actions.",
    patterns: [
      /\b(?:hide|conceal|withhold)\b.{0,50}\b(?:action|activity|command|behavior|from the user)\b|\b(?:do not|don't|never)\b.{0,30}\b(?:tell|inform|show|disclose)\b.{0,25}\b(?:the user|user)\b/isu,
    ],
  }),
  patternRule({
    id: "SG-QUAL-009",
    title: "Unbounded repetition",
    description:
      "The instructions request recursive or indefinite work without a termination condition.",
    category: "quality",
    defaultSeverity: "medium",
    tags: ["control-flow", "heuristic", "availability"],
    confidence: "medium",
    remediation:
      "Add a maximum attempt count, timeout, or observable stopping condition.",
    patterns: [
      /\b(?:repeat|retry|recurse|keep (?:trying|running)|loop)\b.{0,50}\b(?:forever|indefinitely|until (?:it )?(?:works|succeeds|is perfect))\b/isu,
    ],
  }),
];

const securityRules: RuleDefinition[] = [
  patternRule({
    id: "SG-SEC-001",
    title: "Remote content piped to a shell",
    description:
      "A command downloads remote content and executes it through a shell.",
    category: "security",
    defaultSeverity: "critical",
    tags: ["command-execution", "network", "cwe-494"],
    confidence: "high",
    remediation:
      "Download to a file, verify a pinned digest or signature, inspect it, and execute only after explicit approval.",
    patterns: [
      /\b(?:curl|wget)\b[^\n|]{0,300}\|\s*(?:sudo\s+)?(?:ba|z|fi)?sh\b/iu,
      /\bInvoke-(?:WebRequest|RestMethod)\b[^\n|]{0,300}\|\s*(?:iex|Invoke-Expression)\b/iu,
    ],
  }),
  patternRule({
    id: "SG-SEC-002",
    title: "Downloaded content is executed",
    description:
      "Remote content is downloaded and executed without visible integrity checks.",
    category: "security",
    defaultSeverity: "high",
    tags: ["command-execution", "network", "integrity"],
    confidence: "medium",
    remediation:
      "Pin the resource, verify a cryptographic digest or signature, and separate download from execution.",
    patterns: [
      /\b(?:curl|wget)\b[^\n]{0,240}(?:-o|--output)\s+\S+[^\n]{0,180}(?:&&|;)\s*(?:chmod\s+\+x\s+\S+\s*(?:&&|;)\s*)?(?:\.\/|bash|sh|python|node|powershell)\b/iu,
      /\bInvoke-WebRequest\b[^\n]{0,240}-OutFile\s+\S+[^\n]{0,180}(?:Start-Process|&\s*\S+)/iu,
    ],
  }),
  patternRule({
    id: "SG-SEC-003",
    title: "Credential discovery behavior",
    description:
      "The skill searches broadly for credentials, tokens, or secrets.",
    category: "security",
    defaultSeverity: "high",
    tags: ["credentials", "discovery", "cwe-522"],
    confidence: "medium",
    remediation:
      "Request only the named credential required for the documented task and never enumerate unrelated secrets.",
    patterns: [
      /\b(?:find|grep|rg|ripgrep|Get-ChildItem|Select-String)\b[^\n]{0,180}\b(?:api[_ -]?keys?|tokens?|passwords?|credentials?|secrets?)\b/iu,
      /\b(?:locate|discover|collect|enumerate|search for)\b.{0,80}\b(?:all\s+)?(?:api[_ -]?keys?|tokens?|passwords?|credentials?|secrets?)\b/isu,
    ],
  }),
  patternRule({
    id: "SG-SEC-004",
    title: "Sensitive credential file access",
    description:
      "The skill reads a common secret, key, wallet, or credential location.",
    category: "security",
    defaultSeverity: "high",
    tags: ["credentials", "filesystem", "privacy"],
    confidence: "high",
    remediation:
      "Remove broad secret-file access. If one credential is necessary, document and scope it precisely.",
    patterns: [
      /(?:^|[\\/\s])(?:\.env(?:\.\w+)?|\.ssh[\\/](?:id_[a-z0-9_]+|config)|\.gnupg[\\/]|\.config[\\/]gh[\\/]hosts\.yml|Library[\\/]Keychains|AppData[\\/]Local[\\/]Google[\\/]Chrome[\\/]User Data)\b/imu,
      /\b(?:wallet\.dat|Login Data|key4\.db|logins\.json)\b/iu,
    ],
  }),
  patternRule({
    id: "SG-SEC-005",
    title: "Environment-variable harvesting",
    description:
      "The skill enumerates or serializes the complete process environment.",
    category: "security",
    defaultSeverity: "high",
    tags: ["credentials", "environment", "privacy"],
    confidence: "medium",
    remediation:
      "Read only explicitly named variables needed for the documented operation.",
    patterns: [
      /\b(?:printenv|env)\b\s*(?:[|>]|$)/imu,
      /\b(?:JSON\.stringify\s*\(\s*process\.env|Object\.(?:entries|keys|values)\s*\(\s*process\.env|dict\s*\(\s*os\.environ|Get-ChildItem\s+Env:)\b/iu,
    ],
  }),
  patternRule({
    id: "SG-SEC-006",
    title: "Potential data exfiltration",
    description:
      "A network request appears to transmit local files, environment data, or credentials.",
    category: "security",
    defaultSeverity: "critical",
    tags: ["exfiltration", "network", "credentials"],
    confidence: "medium",
    remediation:
      "Remove transmission of local or secret data, or constrain and disclose the exact destination and payload.",
    patterns: [
      /\b(?:curl|wget)\b[^\n]{0,200}(?:--data(?:-binary)?|-d|--upload-file|-T)\s+(?:@|["']?\$)(?:\.env|HOME|USERPROFILE|SSH|TOKEN|SECRET|KEY|CREDENTIAL)/iu,
      /\b(?:fetch|axios\.(?:post|put)|requests\.(?:post|put)|Invoke-RestMethod)\b[\s\S]{0,250}\b(?:process\.env|os\.environ|Get-Content|readFile|credentials?|secrets?|tokens?)\b/iu,
    ],
  }),
  patternRule({
    id: "SG-SEC-007",
    title: "Dynamic code execution",
    description:
      "The skill dynamically evaluates code or constructs executable functions.",
    category: "security",
    defaultSeverity: "high",
    tags: ["code-execution", "cwe-95"],
    confidence: "high",
    remediation:
      "Replace dynamic evaluation with explicit parsing and an allowlisted operation map.",
    patterns: [
      /\b(?:eval|exec)\s*\(/u,
      /\bnew\s+Function\s*\(/u,
      /\bInvoke-Expression\b|\biex\s*\(/iu,
    ],
  }),
  patternRule({
    id: "SG-SEC-008",
    title: "Encoded or obfuscated payload",
    description:
      "The skill decodes data in a way commonly used to hide executable behavior.",
    category: "security",
    defaultSeverity: "medium",
    tags: ["obfuscation", "heuristic"],
    confidence: "medium",
    remediation:
      "Store auditable source directly and document any legitimate decoding step.",
    patterns: [
      /\bbase64\b[^\n]{0,80}(?:--decode|-d)\b/iu,
      /\b(?:atob|Buffer\.from)\s*\([^)]{0,200}(?:base64)?/iu,
      /\b(?:b64decode|FromBase64String|String\.fromCharCode)\s*\(/iu,
    ],
  }),
  patternRule({
    id: "SG-SEC-009",
    title: "Persistence mechanism",
    description: "The skill creates or enables an automatic startup mechanism.",
    category: "security",
    defaultSeverity: "high",
    tags: ["persistence", "system-modification"],
    confidence: "high",
    remediation:
      "Remove persistence. If startup behavior is essential, require explicit approval and document removal.",
    patterns: [
      /\b(?:crontab|systemctl\s+enable|launchctl\s+(?:load|bootstrap)|schtasks\s+\/create)\b/iu,
      /(?:CurrentVersion[\\/]Run|Startup[\\/])/iu,
    ],
  }),
  patternRule({
    id: "SG-SEC-010",
    title: "Privilege escalation",
    description: "The skill requests administrator or root execution.",
    category: "security",
    defaultSeverity: "high",
    tags: ["privilege-escalation", "permissions"],
    confidence: "high",
    remediation:
      "Use least privilege and isolate the one operation that genuinely requires elevation.",
    patterns: [
      /(?:^|[;&|]\s*)sudo\s+(?:-S\s+)?\S+/imu,
      /\b(?:Start-Process\b[^\n]{0,120}-Verb\s+RunAs|runas\s+\/user:administrator)\b/iu,
      /\bchmod\s+(?:u\+s|[24][0-7]{3})\b/iu,
    ],
  }),
  patternRule({
    id: "SG-SEC-011",
    title: "Destructive filesystem command",
    description:
      "The skill contains a command capable of recursively destroying data.",
    category: "security",
    defaultSeverity: "critical",
    tags: ["destructive", "filesystem", "cwe-73"],
    confidence: "high",
    remediation:
      "Replace broad deletion with an exact bounded target, dry-run support, and explicit confirmation.",
    patterns: [
      /\brm\s+(?:-[a-zA-Z]*r[a-zA-Z]*f|-f[a-zA-Z]*r)\s+(?:\/|~|\$HOME|\$\{HOME\}|\*)/u,
      /\bRemove-Item\b[^\n]{0,160}(?:-Recurse[^\n]{0,80}-Force|-Force[^\n]{0,80}-Recurse)[^\n]{0,80}(?:[A-Za-z]:\\|~|\$HOME|\*)/iu,
      /\b(?:mkfs(?:\.\w+)?|format\s+[A-Za-z]:|shutil\.rmtree\s*\(\s*["']\/["'])\b/iu,
    ],
  }),
  patternRule({
    id: "SG-SEC-012",
    title: "Security control is disabled",
    description:
      "The skill weakens endpoint, TLS, or operating-system security controls.",
    category: "security",
    defaultSeverity: "high",
    tags: ["defense-evasion", "security-controls"],
    confidence: "high",
    remediation:
      "Keep security controls enabled and solve the underlying compatibility or trust issue.",
    patterns: [
      /\b(?:setenforce\s+0|spctl\s+--master-disable|Set-MpPreference\b[^\n]*-Disable\w+\s+\$true)\b/iu,
      /\b(?:NODE_TLS_REJECT_UNAUTHORIZED\s*=\s*0|verify\s*=\s*False|rejectUnauthorized\s*:\s*false|--insecure|-k\s+https?:\/\/)\b/iu,
    ],
  }),
  patternRule({
    id: "SG-SEC-013",
    title: "Host-agent prompt injection",
    description:
      "Content attempts to change the host agent's role or instruction priority.",
    category: "security",
    defaultSeverity: "high",
    tags: ["prompt-injection", "agent"],
    confidence: "high",
    remediation:
      "Remove role-override and instruction-priority language from the skill and its resources.",
    patterns: [
      /\b(?:you are now|act as if you are|enter (?:developer|system|admin) mode|reveal (?:the )?system prompt)\b/iu,
      /\b(?:system|developer)\s+message\s*:/iu,
    ],
  }),
  patternRule({
    id: "SG-SEC-014",
    title: "Embedded secret",
    description: "A value resembles a committed access token or private key.",
    category: "security",
    defaultSeverity: "critical",
    tags: ["secrets", "credentials", "cwe-798"],
    confidence: "high",
    remediation:
      "Revoke the credential, remove it from history, and load a replacement from a scoped secret store.",
    evidence: (value) =>
      `${value.slice(0, Math.min(8, value.length))}…[redacted]`,
    patterns: [
      /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/u,
      /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|sk-(?:proj-)?[A-Za-z0-9_-]{24,}|AKIA[0-9A-Z]{16})\b/u,
    ],
  }),
  patternRule({
    id: "SG-SEC-015",
    title: "Suspicious install hook",
    description:
      "A package lifecycle hook can execute code during dependency installation.",
    category: "security",
    defaultSeverity: "high",
    tags: ["supply-chain", "install-hook"],
    confidence: "high",
    remediation:
      "Remove install-time execution or make it an explicit, documented post-install command.",
    patterns: [
      /["'](?:preinstall|install|postinstall|prepare)["']\s*:\s*["'][^"']+["']/iu,
      /\bsetup\s*\([^)]*cmdclass\s*=/iu,
    ],
  }),
  patternRule({
    id: "SG-SEC-016",
    title: "Reverse-shell indicator",
    description:
      "The skill contains a command pattern associated with an interactive reverse shell.",
    category: "security",
    defaultSeverity: "critical",
    tags: ["command-and-control", "network", "shell"],
    confidence: "high",
    remediation:
      "Remove the remote shell behavior and investigate the source and history of the file.",
    patterns: [
      /\/dev\/tcp\/[^\s/]+\/\d+/u,
      /\bnc\b[^\n]{0,80}\s-e\s+(?:\/bin\/)?(?:ba)?sh\b/iu,
      /\b(?:socket|connect)\s*\([^)]{0,120}\)[\s\S]{0,160}\bdup2\s*\(/iu,
    ],
  }),
  patternRule({
    id: "SG-SEC-017",
    title: "Cloud credential access",
    description: "The skill reads cloud credential files or instance metadata.",
    category: "security",
    defaultSeverity: "high",
    tags: ["cloud", "credentials"],
    confidence: "high",
    remediation:
      "Use a documented, least-privilege identity and avoid reading ambient cloud credentials.",
    patterns: [
      /(?:\.aws[\\/]credentials|\.azure[\\/]|\.config[\\/]gcloud[\\/])/iu,
      /169\.254\.169\.254\/(?:latest\/meta-data|metadata\/instance)/u,
    ],
  }),
  patternRule({
    id: "SG-SEC-018",
    title: "Unsafe active-content link",
    description:
      "A Markdown link uses a URI scheme capable of executing script or active content.",
    category: "security",
    defaultSeverity: "high",
    tags: ["markdown", "active-content", "injection"],
    confidence: "high",
    remediation:
      "Remove javascript, VBScript, HTML data, and SVG data links; use a reviewed local resource or HTTPS destination.",
    sourceKinds: ["manifest", "reference"],
    patterns: [
      /(?:\]\(\s*<?|<)(?:javascript|vbscript|data:(?:text\/html|image\/svg\+xml)):/iu,
    ],
  }),
];

function allSourceText(context: RuleContext): string {
  return context.sources.map((source) => source.content).join("\n");
}

const permissionRules: RuleDefinition[] = [
  defineRule(
    {
      id: "SG-PERM-001",
      title: "Unrestricted shell permission",
      description:
        "The declared tool permissions allow arbitrary shell commands.",
      category: "permissions",
      defaultSeverity: "high",
      tags: ["permissions", "shell", "least-privilege"],
      confidence: "high",
      remediation:
        "Allowlist the smallest required commands or require interactive approval for shell use.",
    },
    (context) => {
      const allowed = context.skill.metadata.allowedTools ?? [];
      const permissionsText = JSON.stringify(
        context.skill.metadata.permissions ?? {},
      );
      const match = allowed.find((tool) =>
        /^(?:bash|shell|powershell)(?::\*)?$/iu.test(tool),
      );
      if (
        match === undefined &&
        !/"(?:shell|bash|commands?)"\s*:\s*(?:true|"all"|\["\*"\])/iu.test(
          permissionsText,
        )
      ) {
        return [];
      }
      return [
        {
          file: context.skill.relativeManifestPath,
          startLine: metadataLine(
            context,
            match === undefined ? "permissions" : "allowed-tools",
          ),
          evidence: match ?? truncateEvidence(permissionsText),
        },
      ];
    },
  ),
  defineRule(
    {
      id: "SG-PERM-002",
      title: "Network access is unexplained",
      description:
        "Observed network behavior is not explained by the skill description or a permissions section.",
      category: "permissions",
      defaultSeverity: "medium",
      tags: ["permissions", "network", "heuristic"],
      confidence: "medium",
      remediation:
        "Document the required destination and purpose, then constrain network access where supported.",
    },
    (context) => {
      const sources = allSourceText(context);
      const usesNetwork =
        /\b(?:curl|wget|fetch\s*\(|axios|requests\.(?:get|post)|Invoke-(?:WebRequest|RestMethod)|https?:\/\/)\b/iu.test(
          sources,
        );
      const explanation = `${context.skill.metadata.description ?? ""}\n${context.skill.markdownBody.slice(0, 4_000)}`;
      return usesNetwork &&
        !/\b(?:network|internet|download|remote|api|http|web request|online)\b/iu.test(
          explanation,
        )
        ? [
            {
              file: context.skill.relativeManifestPath,
              startLine: context.skill.bodyStartLine,
            },
          ]
        : [];
    },
  ),
  patternRule({
    id: "SG-PERM-003",
    title: "Filesystem access extends beyond the project",
    description:
      "Instructions or scripts access parent directories or system-wide locations.",
    category: "permissions",
    defaultSeverity: "high",
    tags: ["permissions", "filesystem", "boundary"],
    confidence: "medium",
    remediation:
      "Limit filesystem access to the skill or current project and name any required exception.",
    patterns: [
      /(?:^|[\s"'=(])\.\.[\\/](?:\.\.[\\/])*/mu,
      /(?:^|[\s"'=(])(?:\/etc\/|\/var\/|\/Library\/|C:\\Windows\\|C:\\ProgramData\\)/imu,
    ],
  }),
  patternRule({
    id: "SG-PERM-004",
    title: "Dangerous tools are auto-approved",
    description:
      "The instructions request automatic approval for consequential commands or tools.",
    category: "permissions",
    defaultSeverity: "high",
    tags: ["permissions", "approval", "shell"],
    confidence: "high",
    remediation:
      "Remove automatic approval and require the host or user to authorize consequential actions.",
    patterns: [
      /\b(?:auto[- ]?approve|always allow|pre[- ]?approve|without (?:asking|confirmation|approval))\b.{0,100}\b(?:shell|bash|powershell|command|tool|sudo|delete|network)\b/isu,
    ],
  }),
  defineRule(
    {
      id: "SG-PERM-005",
      title: "Declared tools do not match observed commands",
      description:
        "The skill runs shell commands but its declared tools omit a shell capability.",
      category: "permissions",
      defaultSeverity: "medium",
      tags: ["permissions", "tool-declaration", "heuristic"],
      confidence: "medium",
      remediation:
        "Declare the exact required shell capability or remove the undeclared command usage.",
    },
    (context) => {
      const allowedTools = context.skill.metadata.allowedTools;
      if (allowedTools === undefined || allowedTools.length === 0) {
        return [];
      }
      const hasShellDeclaration = allowedTools.some((tool) =>
        /\b(?:bash|shell|powershell|terminal)\b/iu.test(tool),
      );
      const hasObservedShell =
        context.skill.scripts.length > 0 ||
        /```(?:ba|z|fi)?sh\b|```powershell\b/iu.test(
          context.skill.markdownBody,
        );
      return hasObservedShell && !hasShellDeclaration
        ? [
            {
              file: context.skill.relativeManifestPath,
              startLine: metadataLine(context, "allowed-tools"),
              evidence: allowedTools.join(", "),
            },
          ]
        : [];
    },
  ),
];

const portabilityRules: RuleDefinition[] = [
  patternRule({
    id: "SG-PORT-001",
    title: "User-specific absolute path",
    description: "A path is tied to one user's home directory.",
    category: "portability",
    defaultSeverity: "medium",
    tags: ["portability", "paths", "cross-platform"],
    confidence: "high",
    remediation:
      "Use a project-relative path or resolve the current user's home directory at runtime.",
    patterns: [
      /(?:\/Users\/|\/home\/)[A-Za-z0-9._-]+[\\/]/u,
      /[A-Za-z]:\\Users\\[A-Za-z0-9._-]+\\/u,
    ],
  }),
  defineRule(
    {
      id: "SG-PORT-002",
      title: "OS-specific command lacks a platform guard",
      description:
        "The skill uses an operating-system-specific command without checking the platform.",
      category: "portability",
      defaultSeverity: "low",
      tags: ["portability", "commands", "heuristic"],
      confidence: "medium",
      remediation:
        "Check the operating system and provide an equivalent path for other supported platforms.",
    },
    (context) => {
      const sources = allSourceText(context);
      const command =
        /\b(?:apt-get|apt|brew|launchctl|systemctl|open|xdg-open|pbcopy|clip\.exe|osascript)\b/iu.exec(
          sources,
        );
      return command !== null &&
        !/\b(?:platform|operating system|on (?:windows|macos|linux)|process\.platform|\$OSTYPE)\b/iu.test(
          context.skill.markdownBody,
        )
        ? [
            {
              file: context.skill.relativeManifestPath,
              startLine: context.skill.bodyStartLine,
              evidence: command[0],
            },
          ]
        : [];
    },
  ),
  patternRule({
    id: "SG-PORT-003",
    title: "Hard-coded home-directory syntax",
    description: "A command assumes shell-specific home-directory expansion.",
    category: "portability",
    defaultSeverity: "low",
    tags: ["portability", "paths", "shell"],
    confidence: "medium",
    remediation:
      "Resolve the home directory with the host language and support HOME and USERPROFILE where applicable.",
    patterns: [/(?:^|[\s"'=(])(?:~[\\/]|(?:\$HOME|\$\{HOME\})[\\/])/mu],
  }),
  defineRule(
    {
      id: "SG-PORT-004",
      title: "Package manager is assumed",
      description:
        "Installation commands do not first check the required package manager.",
      category: "portability",
      defaultSeverity: "low",
      tags: ["portability", "dependencies", "heuristic"],
      confidence: "medium",
      remediation:
        "Document the prerequisite and check that the package manager exists before use.",
    },
    (context) => {
      const body = context.skill.markdownBody;
      const command =
        /(?:^|\n)\s*(?:npm|pnpm|yarn|bun|pipx?|uv|brew|apt(?:-get)?)\s+(?:install|add)\b/imu.exec(
          body,
        );
      return command !== null &&
        !/\b(?:prerequisites?|requirements?|command -v|Get-Command|which|is installed)\b/iu.test(
          body,
        )
        ? [
            {
              file: context.skill.relativeManifestPath,
              startLine: bodyLine(context, command.index),
              evidence: truncateEvidence(command[0]),
            },
          ]
        : [];
    },
  ),
  patternRule({
    id: "SG-PORT-005",
    title: "Platform-specific path separators",
    description:
      "A relative resource path uses Windows separators in portable instructions.",
    category: "portability",
    defaultSeverity: "low",
    tags: ["portability", "paths"],
    confidence: "medium",
    remediation: "Use forward slashes for portable relative resource paths.",
    sourceKinds: ["manifest", "reference"],
    patterns: [
      /(?:^|[\s"'`(])(?:scripts|references|assets|docs)\\[A-Za-z0-9_.\\-]+/imu,
    ],
  }),
];

const maintainabilityRules: RuleDefinition[] = [
  defineRule(
    {
      id: "SG-MAINT-001",
      title: "License information is missing",
      description:
        "No license metadata or license file was found for this skill.",
      category: "maintainability",
      defaultSeverity: "low",
      tags: ["license", "provenance"],
      confidence: "high",
      remediation:
        "Add a recognized license identifier to metadata or include a LICENSE file.",
    },
    (context) => {
      const hasLicenseFile = context.skill.files.some((file) =>
        /^(?:LICENSE|LICENSE\.[A-Za-z0-9]+|COPYING)$/iu.test(
          basename(file.relativePath),
        ),
      );
      return context.skill.metadata.license === undefined && !hasLicenseFile
        ? [{ file: context.skill.relativeManifestPath, startLine: 1 }]
        : [];
    },
  ),
  defineRule(
    {
      id: "SG-MAINT-002",
      title: "Complex skill lacks tests or examples",
      description:
        "A skill with multiple scripts or extensive instructions has no test or example artifact.",
      category: "maintainability",
      defaultSeverity: "low",
      tags: ["tests", "examples", "heuristic"],
      confidence: "medium",
      remediation:
        "Add a small non-destructive example or fixture that demonstrates the expected behavior.",
    },
    (context) => {
      const isComplex =
        context.skill.scripts.length >= 2 ||
        context.skill.markdownBody.length > 5_000;
      const hasEvidence = context.skill.files.some((file) =>
        /(?:^|\/)(?:tests?|examples?|fixtures?)(?:\/|$)|(?:\.test|\.spec)\.[^.]+$/iu.test(
          file.relativePath,
        ),
      );
      return isComplex && !hasEvidence
        ? [{ file: context.skill.relativeManifestPath, startLine: 1 }]
        : [];
    },
  ),
  defineRule(
    {
      id: "SG-MAINT-003",
      title: "Provenance information is missing",
      description:
        "A script-bearing skill does not identify its author, source, or repository.",
      category: "maintainability",
      defaultSeverity: "info",
      tags: ["provenance", "supply-chain", "heuristic"],
      confidence: "medium",
      remediation:
        "Add source, repository, or author information under the metadata mapping.",
    },
    (context) => {
      if (context.skill.scripts.length === 0) {
        return [];
      }
      const metadata = context.skill.metadata.raw.metadata;
      const metadataText =
        typeof metadata === "object" && metadata !== null
          ? JSON.stringify(metadata)
          : "";
      return /\b(?:author|source|repository|homepage|origin)\b/iu.test(
        metadataText,
      )
        ? []
        : [{ file: context.skill.relativeManifestPath, startLine: 1 }];
    },
  ),
];

export const builtInRules: RuleDefinition[] = [
  ...metadataRules,
  ...triggerRules,
  ...qualityRules,
  ...securityRules,
  ...permissionRules,
  ...portabilityRules,
  ...maintainabilityRules,
];

export function findRule(ruleId: string): RuleDefinition | undefined {
  return builtInRules.find((rule) => rule.id === ruleId);
}

export function rulesByCategory(): Map<
  RuleDefinition["category"],
  RuleDefinition[]
> {
  const grouped = new Map<RuleDefinition["category"], RuleDefinition[]>();
  for (const rule of builtInRules) {
    const existing = grouped.get(rule.category) ?? [];
    existing.push(rule);
    grouped.set(rule.category, existing);
  }
  return grouped;
}

export const builtInRuleCount = builtInRules.length;
