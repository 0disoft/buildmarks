import type { ObservationSnapshot } from "../snapshot/snapshot.js";
import type { EvaluationOptions } from "./report.js";
import { replaySnapshot } from "./replay.js";
import { suggestions } from "./trace.js";

export function simulateImprovements(snapshot: ObservationSnapshot, repositoryId: string,
  additions: readonly string[], options: EvaluationOptions = {}) {
  if (!additions.length || new Set(additions).size !== additions.length) throw new Error("Specify distinct additions");
  const settings = { ...options, includeTrace: true };
  const baseline = replaySnapshot(snapshot, settings);
  const original = baseline.evaluations.find(repo => repo.id === repositoryId);
  if (!original) throw new Error("Unknown or unevaluated repository ID");
  const candidate = structuredClone(snapshot);
  const observations = candidate.repositories.find(repo => repo.id === repositoryId)!.observations;
  const changes = [];
  for (const action of additions) {
    if (action === "examples") {
      const shape = observations.codebaseShape;
      if (shape.state !== "observed") throw new Error("Examples require measured file counts");
      changes.push({ action, alreadyPresent: shape.value.exampleFileCount > 0 });
      shape.value.exampleFileCount = Math.max(1, shape.value.exampleFileCount);
      continue;
    }
    if (!Object.hasOwn(suggestions, action)) throw new Error("Unsupported addition: " + action);
    const item = observations[action as keyof typeof suggestions];
    if (item.state !== "observed") throw new Error("Cannot simulate unmeasured addition: " + action);
    changes.push({ action, alreadyPresent: item.value === true });
    item.value = true;
  }
  const simulated = replaySnapshot(candidate, settings);
  const updated = simulated.evaluations.find(repo => repo.id === repositoryId)!;
  const decisions = new Map(original.trace!.decisions.map(d => [d.criterionId, d.status]));
  const changedCriteria = updated.trace!.decisions.filter(d => decisions.get(d.criterionId) !== d.status)
    .map(d => ({ criterionId: d.criterionId, before: decisions.get(d.criterionId), after: d.status }));
  function difference(before: number | null, after: number | null) {
    return { before, after, delta: before === null || after === null ? null : after - before };
  }
  return { simulation: true, repositoryId, changes, changedCriteria,
    repository: difference(original.assessment.score, updated.assessment.score),
    profile: difference(baseline.profile.assessment.score, simulated.profile.assessment.score),
    ...(original.project && updated.project ? { project: difference(original.project.assessment.score, updated.project.assessment.score) } : {}) };
}
