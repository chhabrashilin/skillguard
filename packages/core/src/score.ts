import type {
  CategoryScore,
  Finding,
  RuleCategory,
  SkillScore,
} from "./types.js";
import { SCORE_VERSION } from "./types.js";

export const categoryWeights: Record<RuleCategory, number> = {
  specification: 15,
  trigger: 15,
  quality: 15,
  security: 25,
  permissions: 15,
  portability: 5,
  maintainability: 10,
};

const penaltyFraction: Record<Finding["severity"], number> = {
  critical: 1,
  high: 0.7,
  medium: 0.35,
  low: 0.15,
  info: 0,
};

function rating(value: number): SkillScore["label"] {
  if (value >= 90) {
    return "Excellent";
  }
  if (value >= 75) {
    return "Good";
  }
  if (value >= 50) {
    return "Needs review";
  }
  if (value >= 25) {
    return "High risk";
  }
  return "Critical risk";
}

export function calculateScore(findings: Finding[]): SkillScore {
  const categories: CategoryScore[] = Object.entries(categoryWeights).map(
    ([category, maximum]) => {
      const categoryFindings = findings.filter(
        (finding) => finding.category === category,
      );
      const deduction = categoryFindings.reduce(
        (total, finding) =>
          total + Math.ceil(maximum * penaltyFraction[finding.severity]),
        0,
      );
      return {
        category: category as RuleCategory,
        maximum,
        score: Math.max(0, maximum - deduction),
      };
    },
  );

  let value = categories.reduce((total, category) => total + category.score, 0);
  if (findings.some((finding) => finding.severity === "critical")) {
    value = Math.min(value, 49);
  } else if (findings.some((finding) => finding.severity === "high")) {
    value = Math.min(value, 69);
  }

  return {
    value,
    label: rating(value),
    version: SCORE_VERSION,
    categories,
  };
}
