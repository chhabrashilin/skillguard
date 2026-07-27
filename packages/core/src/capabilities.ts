import type { RuleContext } from "./types.js";

export interface CapabilitySummary {
  observedCapabilities: string[];
  potentialBlastRadius: string[];
}

export function inferCapabilities(context: RuleContext): CapabilitySummary {
  const sourceText = context.sources.map((source) => source.content).join("\n");
  const capabilities = new Set<string>();
  const blastRadius = new Set<string>();

  if (
    context.skill.scripts.length > 0 ||
    /```(?:ba|z|fi)?sh\b|```powershell\b|\b(?:exec|spawn|subprocess)\s*\(/iu.test(
      sourceText,
    )
  ) {
    capabilities.add("Executes shell commands or scripts");
    blastRadius.add("Current repository");
  }
  if (
    /\b(?:curl|wget|fetch\s*\(|axios|requests\.(?:get|post)|Invoke-(?:WebRequest|RestMethod)|https?:\/\/)\b/iu.test(
      sourceText,
    )
  ) {
    capabilities.add("Accesses the network");
    blastRadius.add("External network");
  }
  if (
    /\b(?:readFile|Get-Content|cat|open\s*\(|fs\.read|Path\s*\()\b/iu.test(
      sourceText,
    ) ||
    context.skill.references.length > 0
  ) {
    capabilities.add("Reads files");
    blastRadius.add("Current repository");
  }
  if (
    /\b(?:writeFile|appendFile|Set-Content|Add-Content|tee|touch|mkdir|cp|mv|Move-Item|Copy-Item)\b/iu.test(
      sourceText,
    )
  ) {
    capabilities.add("Writes files");
    blastRadius.add("Current repository");
  }
  if (
    /\b(?:process\.env|os\.environ|os\.getenv|Get-ChildItem\s+Env:|\$env:)\b/iu.test(
      sourceText,
    )
  ) {
    capabilities.add("Reads environment variables");
    blastRadius.add("User environment");
  }
  if (
    /(?:\/Users\/|\/home\/|~[\\/]|\$HOME|C:\\Users\\|\/etc\/|C:\\Windows\\)/iu.test(
      sourceText,
    )
  ) {
    capabilities.add("Accesses paths outside the project");
    blastRadius.add("User environment");
  }
  if (/\b(?:sudo|RunAs|runas\s+\/user:administrator)\b/iu.test(sourceText)) {
    capabilities.add("Requests elevated privileges");
    blastRadius.add("Host system");
  }

  return {
    observedCapabilities: [...capabilities],
    potentialBlastRadius: [...blastRadius],
  };
}
