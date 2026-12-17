import { scoreRepository, type ScoreRepoOptions } from "../scoring/score-repo.js";
import { fields } from "../snapshot/profile-adapter.js";
import type { CriterionAssessment, RepositoryInput } from "../shared/types.js";
import type { compileProjectPolicies } from "./project-policy.js";
import type { RepositoryEvaluation } from "./report.js";
import { suggestions } from "./trace.js";

export interface Improvement {
  repositoryId: string;
  action: string;
  label: string;
  effort: "low" | "medium" | "high";
  criterionIds: string[];
  changedCriteria: string[];
  delta: number | null;
  projectDelta?: number | null;
}

export function repositoryImprovements(repo: RepositoryEvaluation, input: RepositoryInput,
  options: ScoreRepoOptions & { now: Date }, assessProject?: ReturnType<typeof compileProjectPolicies>): Improvement[] {
  const { decisions, observations } = repo.trace!;
  const actions = new Map<string, Improvement>();
  for (const decision of decisions) {
    if (decision.status !== "unmet") continue;
    for (const key of decision.observationKeys) {
      const item = observations[key];
      if (item?.state !== "observed") continue;
      const example = key === "codebaseShape" && decision.criterionId.endsWith("examples") &&
        input.codebaseShape?.exampleFileCount === 0;
      const label = example ? "example or fixture files" : suggestions[key];
      if (!label || (!example && item.value !== false)) continue;
      const action = example ? "examples" : key;
      const existing = actions.get(action);
      if (existing) {
        existing.criterionIds.push(decision.criterionId);
        continue;
      }
      const modified = example ? { ...input, codebaseShape: { ...input.codebaseShape!, exampleFileCount: 1 } }
        : { ...input, [fields[key]]: true };
      const next = scoreRepository(modified, options);
      const dimensions = Object.fromEntries(Object.entries(next.dimensions).map(([key, area]) => [key, area.assessment]));
      const extra: CriterionAssessment[] = [];
      const project = assessProject?.({ ...repo, repositoryKind: next.repositoryKind, dimensions }, modified, options.now, extra);
      const before = repo.assessment.score;
      const after = next.assessment.score;
      const changedCriteria = Object.values(next.dimensions).flatMap(area =>
        area.assessment.criteria.filter(criterion => criterion.observed === true &&
          decisions.some(d => d.criterionId === criterion.criterionId && d.status === "unmet"))
          .map(criterion => criterion.criterionId));
      for (const check of extra) {
        if (check.observed && decisions.some(d => d.criterionId === check.criterionId && d.status === "unmet")) {
          changedCriteria.push(check.criterionId);
        }
      }
      actions.set(action, { repositoryId: repo.id, action, label, criterionIds: [decision.criterionId],
        ...(project ? { projectDelta: project.assessment.score === null || repo.project?.assessment.score == null
          ? null : project.assessment.score - repo.project.assessment.score } : {}),
        changedCriteria, delta: before === null || after === null ? null : after - before,
        effort: key === "tests" ? "high" : ["ci", "releases", "demoOrDocs", "codebaseShape"].includes(key) ? "medium" : "low" });
    }
  }
  return [...actions.values()];
}

export const effortRank = { low: 0, medium: 1, high: 2 };
export function prioritize(a: Improvement, b: Improvement) {
  return (b.delta ?? -Infinity) - (a.delta ?? -Infinity) ||
    b.changedCriteria.length - a.changedCriteria.length || effortRank[a.effort] - effortRank[b.effort];
}
