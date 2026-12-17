import { assessCriterion } from "../scoring/assessment.js";
import { methodologyCriteria, type CriterionDefinition } from "../scoring/methodology-v2.js";
import { buildGapLimitations } from "../scoring/gaps.js";
import { codebaseShapePolicy as shape } from "../shared/evidence-policy.js";
import { reportDisplayPolicy } from "../shared/report-policy.js";
import { dimensionLabels, signalDimensions, type CriterionAssessment, type RepositoryInput,
  type RepositoryObservationKey, type SignalGap, type UserSignalGapsReport } from "../shared/types.js";
import type { RepositorySnapshot } from "../snapshot/snapshot.js";
import type { RepositoryEvaluation } from "./report.js";

const definitions = new Map<string, CriterionDefinition>(methodologyCriteria.map(rule => [rule.id, rule]));

export interface CriterionDecision {
  criterionId: string;
  status: "met" | "unmet" | "unavailable" | "not-applicable";
  condition: string;
  observationKeys: readonly RepositoryObservationKey[];
  reason: string;
}

export interface EvaluationTrace {
  observations: Partial<Pick<RepositorySnapshot["observations"], RepositoryObservationKey>>;
  decisions: CriterionDecision[];
}

function condition(rule: CriterionDefinition): string {
  const tests = `At least ${shape.minimumTestFiles} test files or ${shape.minimumTestToSourceRatio * 100}% test files`;
  switch (rule.check) {
    case "test-surface": return tests;
    case "tests-backed-by-files": return "Tests detected. " + tests;
    case "compact-source-shape":
      return `At least ${shape.minimumSourceFiles} source files, median size above zero and at most ${shape.maximumMedianSourceFileBytes} bytes, 90th percentile at most ${shape.maximumP90SourceFileBytes} bytes and at most ${shape.maximumOversizedSourceFileRatio * 100}% oversized files`;
    default: return rule.label.replace(/ (both )?found$/, "");
  }
}

function explain(criterion: CriterionAssessment, kind: string,
  observations: EvaluationTrace["observations"]): CriterionDecision {
  const rule = definitions.get(criterion.criterionId)!;
  const base = { criterionId: rule.id, condition: condition(rule) };
  if (criterion.applicability === "not-applicable") {
    return { ...base, status: "not-applicable", observationKeys: [], reason: `Excluded for ${kind} projects` };
  }
  const observationKeys = [...rule.observations];
  if (criterion.observed === null) {
    const missing = observationKeys.filter(key => observations[key]?.state !== "observed");
    return { ...base, status: "unavailable", observationKeys,
      reason: missing.length ? "Missing observations: " + missing.join(", ") : "Inconsistent measurements" };
  }
  return { ...base, observationKeys, status: criterion.observed ? "met" : "unmet",
    reason: criterion.observed ? "Condition satisfied" : describeFailure(observationKeys, observations) };
}

function describeFailure(keys: readonly RepositoryObservationKey[], observations: EvaluationTrace["observations"]) {
  const absent = keys.filter(key => {
    const observation = observations[key];
    return observation?.state === "observed" && observation.value === false;
  });
  if (absent.length) return "Not detected: " + absent.join(", ");
  if (keys.includes("codebaseShape")) return "File measurements do not meet this condition";
  return "Dates do not meet the required time window";
}

export function traceEvaluation(result: RepositoryEvaluation, snapshot: RepositorySnapshot,
  input: RepositoryInput, now?: Date): EvaluationTrace {
  const observations: EvaluationTrace["observations"] = {};
  const decisions: CriterionDecision[] = [];
  const criteria = signalDimensions.flatMap(dimension => result.dimensions[dimension]!.criteria);
  if (now && result.project) {
    const seen = new Set(criteria.map(item => item.criterionId));
    const unavailable = new Set(input.unavailableObservations);
    for (const id of result.project.dimensions.flatMap(area => area.criteria)) {
      if (seen.has(id)) continue;
      seen.add(id);
      criteria.push(assessCriterion(input, result.repositoryKind, now, result.name, definitions.get(id)!, unavailable));
    }
  }
  for (const criterion of criteria) {
    if (criterion.applicability !== "not-applicable") {
      for (const key of definitions.get(criterion.criterionId)!.observations) {
        if (observations[key]) continue;
        const item = snapshot.observations[key];
        // Only copy validated fields. Private free-text reasons can contain paths or names.
        if (item.state !== "observed") {
          observations[key] = { state: item.state, reason: input.visibility === "private"
            ? "Private observation not available" : item.reason };
        } else {
          const value = key === "codebaseShape" ? { ...input.codebaseShape! } : item.value;
          Object.assign(observations, { [key]: { state: "observed", sourceId: item.sourceId,
            observedAt: item.observedAt === null ? null : new Date(item.observedAt).toISOString(), value } });
        }
      }
    }
    decisions.push(explain(criterion, result.repositoryKind.kind, observations));
  }
  return { observations, decisions };
}

export const suggestions: Partial<Record<RepositoryObservationKey, string>> = {
  readme: "README", license: "license", usageGuide: "usage guide", ci: "CI workflow",
  tests: "tests", changelog: "changelog", contributing: "contribution guide",
  codeOfConduct: "code of conduct", securityPolicy: "security policy", releases: "release",
  demoOrDocs: "docs or demo", packageArtifact: "package manifest"
};

export function missingSuggestion(criterionId: string, key: RepositoryObservationKey,
  observations: EvaluationTrace["observations"]) {
  if (key === "codebaseShape") {
    const shape = observations.codebaseShape;
    if (shape?.state !== "observed" || shape.value.exampleFileCount !== 0) return;
    const check = definitions.get(criterionId)!.check;
    if (check === "examples" || check === "docs-backed-by-examples" || check === "install-backed-by-examples") {
      return { action: "examples", label: "example or fixture files" };
    }
    return;
  }
  const item = observations[key];
  const label = suggestions[key];
  if (label && item?.state === "observed" && item.value === false) return { action: key, label };
}

export function evaluatedGaps(profile: Pick<UserSignalGapsReport, "username" | "generatedAt" | "signalVisibility">,
  featured: readonly RepositoryEvaluation[]): UserSignalGapsReport {
  const gaps: SignalGap[] = [];
  for (const repo of featured) {
    const { decisions, observations } = repo.trace!;
    for (const dimension of signalDimensions) {
      const missing = new Set<string>();
      const criterionIds: string[] = [];
      for (const decision of decisions) {
        const rule = definitions.get(decision.criterionId)!;
        if (decision.status !== "unmet" || rule.dimension !== dimension) continue;
        let actionable = false;
        for (const key of decision.observationKeys) {
          const suggestion = missingSuggestion(decision.criterionId, key, observations);
          if (!suggestion) continue;
          missing.add(suggestion.label);
          actionable = true;
        }
        if (actionable) criterionIds.push(rule.id);
      }
      if (missing.size) gaps.push({ repository: repo.name, repositoryId: repo.id, dimension,
        missing: [...missing], criterionIds, whyItMatters: `These checks contribute to ${dimensionLabels[dimension]}.` });
      if (gaps.length >= reportDisplayPolicy.gapLimit) break;
    }
    if (gaps.length >= reportDisplayPolicy.gapLimit) break;
  }
  const { username, generatedAt, signalVisibility } = profile;
  return { username, generatedAt, ...(signalVisibility ? { signalVisibility: { ...signalVisibility } } : {}),
    gaps, limitations: buildGapLimitations(signalVisibility?.privateRepositoriesIncluded === true) };
}
