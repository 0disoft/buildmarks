import type { ObservationSnapshot } from "../snapshot/snapshot.js";
import { fields } from "../snapshot/profile-adapter.js";
import { resolveRepositoryKind } from "../scoring/repository-kind.js";
import { scoreRepository } from "../scoring/score-repo.js";
import { assessProfile } from "../scoring/score-user.js";
import type { CriterionReuse } from "../scoring/assessment.js";
import type { RepositoryObservationKey } from "../shared/types.js";
import { scoreSnapshot, scoreDetails, type EvaluationOptions } from "./report.js";
import { replayTime } from "./replay.js";
import { suggestions, traceEvaluation } from "./trace.js";

export function applyAdditions(candidate: ObservationSnapshot["repositories"][number],
  original: import("../shared/types.js").RepositoryInput, additions: readonly string[]) {
  const observations = candidate.observations;
  const input = { ...original };
  const changed = new Set<RepositoryObservationKey>();
  const changes = [];
  for (const action of additions) {
    if (action === "examples") {
      const shape = observations.codebaseShape;
      if (shape.state !== "observed") throw new Error("Examples require measured file counts");
      changes.push({ action, alreadyPresent: shape.value.exampleFileCount > 0 });
      if (!shape.value.exampleFileCount) changed.add("codebaseShape");
      shape.value.exampleFileCount = Math.max(1, shape.value.exampleFileCount);
      input.codebaseShape = { ...input.codebaseShape!, exampleFileCount: shape.value.exampleFileCount };
      continue;
    }
    if (!Object.hasOwn(suggestions, action)) throw new Error("Unsupported addition: " + action);
    const item = observations[action as keyof typeof suggestions];
    if (item.state !== "observed") throw new Error("Cannot simulate unmeasured addition: " + action);
    changes.push({ action, alreadyPresent: item.value === true });
    const key = action as RepositoryObservationKey;
    if (!item.value) changed.add(key);
    Object.assign(input, { [fields[key]]: true });
    item.value = true;
  }
  return { input, changes, changed };
}

export function simulateImprovements(snapshot: ObservationSnapshot, repositoryId: string,
  additions: readonly string[], options: EvaluationOptions = {}) {
  if (!additions.length || new Set(additions).size !== additions.length) throw new Error("Specify distinct additions");
  const baseline = scoreSnapshot(snapshot, { ...options, now: replayTime(snapshot, options) });
  const target = baseline.evaluated.find(item => baseline.snapshots.get(item.input)!.id === repositoryId);
  if (!target) throw new Error("Unknown or unevaluated repository ID");
  const original = scoreDetails(repositoryId, target.scored, target.input, baseline);
  const source = baseline.snapshots.get(target.input)!;
  const candidate = structuredClone(source);
  const { input, changes, changed } = applyAdditions(candidate, target.input, additions);
  // A kind change can affect applicability even for checks with unchanged observations.
  const reuse: CriterionReuse | undefined = resolveRepositoryKind(input).kind === original.repositoryKind.kind ? {
    previous: original.dimensions, changed, reused: 0, reusedDimensions: new Set(),
    outcomes: Object.fromEntries(Object.values(original.dimensions).flatMap(area =>
      area.criteria.map(check => [check.criterionId, check.observed])))
  } : undefined;
  const scored = scoreRepository(input, baseline.scoring, reuse);
  const updated = scoreDetails(repositoryId, scored, input, baseline);
  const areas = Object.fromEntries(Array.from(reuse?.reusedDimensions ?? [], key =>
    [key, baseline.profile.dimensionAssessments[key]]));
  const evaluated = baseline.evaluated.map(item => item === target ? { input, scored } : item);
  const simulated = assessProfile(evaluated, baseline.collection, baseline.scoring.weights, areas);
  const decisions = new Map(traceEvaluation(original, source, target.input, baseline.scoring.now).decisions.map(d => [d.criterionId, d.status]));
  const changedCriteria = traceEvaluation(updated, candidate, input, baseline.scoring.now).decisions
    .filter(d => decisions.get(d.criterionId) !== d.status)
    .map(d => ({ criterionId: d.criterionId, before: decisions.get(d.criterionId), after: d.status }));
  function difference(before: number | null, after: number | null) {
    return { before, after, delta: before === null || after === null ? null : after - before };
  }
  return { simulation: true, repositoryId, changes, changedCriteria,
    repository: difference(original.assessment.score, updated.assessment.score),
    profile: difference(baseline.profile.resultStatus === "unavailable" ? null : baseline.profile.assessment.score,
      simulated.resultStatus === "unavailable" ? null : simulated.assessment.score),
    ...(original.project && updated.project ? { project: difference(original.project.assessment.score, updated.project.assessment.score) } : {}) };
}
