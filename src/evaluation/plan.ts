import { signalDimensions, type SignalDimension } from "../shared/types.js";
import type { ObservationSnapshot } from "../snapshot/snapshot.js";
import { scoreRepository } from "../scoring/score-repo.js";
import { assessProfile } from "../scoring/score-user.js";
import { scoreDetails, scoreSnapshot, type EvaluationOptions, type EvaluationReport } from "./report.js";
import { replaySnapshot } from "./replay.js";
import { effortRank, type Improvement } from "./improvements.js";
import { applyAdditions } from "./simulation.js";
import { digest } from "./digest.js";

export interface PlanOptions {
  repositoryId?: string;
  limit?: number;
  target?: number;
  goal?: SignalDimension;
  effort?: Improvement["effort"];
}

function difference(before: number | null, after: number | null) {
  return { before, after, delta: before === null || after === null ? null : after - before };
}

type Policies = Pick<EvaluationOptions, "policy" | "projectPolicies">;

export function planImprovements(snapshot: ObservationSnapshot, filters: PlanOptions = {}, policies: Policies = {}) {
  const { repositoryId, limit = 5, target, goal, effort = "high" } = filters;
  if (!Number.isInteger(limit) || limit < 1 || limit > 50) throw new Error("Limit must be 1 to 50");
  if (target !== undefined && (!Number.isInteger(target) || target < 0 || target > 100)) throw new Error("Target must be 0 to 100");
  if (!Object.hasOwn(effortRank, effort) || (goal !== undefined && !signalDimensions.includes(goal))) throw new Error("Invalid effort or goal");
  const report = replaySnapshot(snapshot, policies);
  const context = scoreSnapshot(snapshot, { ...policies, now: new Date(report.profile.generatedAt) });
  const byId = new Map(context.evaluated.map((item, i) => [context.snapshots.get(item.input)!.id, i]));
  if (repositoryId !== undefined && !byId.has(repositoryId)) throw new Error("Unknown or unevaluated repository ID");
  const evaluated = [...context.evaluated];
  const sources = new Map(snapshot.repositories.map(repo => [repo.id, repo]));
  const details = new Map(report.evaluations.map(repo => [repo.id, repo]));
  const candidates = report.improvements!.filter(item =>
    (!repositoryId || item.repositoryId === repositoryId) && effortRank[item.effort] <= effortRank[effort] &&
    (!goal || item.criterionIds.some(id => id.startsWith(goal + "."))));
  candidates.sort((a,b) => ((b.delta ?? 0) + (b.projectDelta ?? 0)) - ((a.delta ?? 0) + (a.projectDelta ?? 0)));
  const actions: Improvement[] = [];
  let profile = report.profile.assessment.score;
  function objective() {
    return repositoryId ? details.get(repositoryId)!.assessment.score : profile;
  }
  function trial(item: Improvement) {
    const index = byId.get(item.repositoryId)!;
    const baseline = sources.get(item.repositoryId)!;
    const source = structuredClone(baseline);
    const { input } = applyAdditions(source, evaluated[index]!.input, [item.action]);
    const scored = scoreRepository(input, context.scoring);
    const next = scoreDetails(item.repositoryId, scored, input, context);
    const current = details.get(item.repositoryId)!;
    const common = difference(current.assessment.score, next.assessment.score);
    const project = difference(current.project?.assessment.score ?? null, next.project?.assessment.score ?? null);
    const gain = (common.delta ?? 0) + (target !== undefined && repositoryId ? 0 : project.delta ?? 0);
    return { index, baseline, source, input, scored, next, gain, item };
  }
  // A trial depends only on its repository. Committing an action replaces that source.
  const trials = new Map<Improvement, ReturnType<typeof trial>>();
  function currentTrial(item: Improvement) {
    const cached = trials.get(item);
    if (cached && cached.baseline === sources.get(item.repositoryId)) return cached;
    const result = trial(item);
    trials.set(item, result);
    return result;
  }
  while (actions.length < limit && candidates.length && (target === undefined || (objective() ?? -1) < target)) {
    const ranked = candidates.slice(0, 24).map(currentTrial).sort((a,b) => b.gain - a.gain);
    const best = ranked[0]!;
    trials.delete(best.item);
    candidates.splice(candidates.indexOf(best.item), 1);
    if (best.gain < 0) continue;
    actions.push(best.item);
    evaluated[best.index] = { input: best.input, scored: best.scored };
    sources.set(best.item.repositoryId, best.source);
    details.set(best.item.repositoryId, best.next);
    const assessment = assessProfile(evaluated, context.collection, context.scoring.weights);
    profile = assessment.resultStatus === "unavailable" ? null : assessment.assessment.score;
  }
  const selected = new Set(actions.map(item => item.repositoryId));
  if (repositoryId) selected.add(repositoryId);
  const repositories = report.evaluations.filter(repo => selected.has(repo.id)).map(repo => {
    const next = details.get(repo.id)!;
    return { id: repo.id, common: difference(repo.assessment.score, next.assessment.score),
      project: difference(repo.project?.assessment.score ?? null, next.project?.assessment.score ?? null) };
  });
  const data = {
    schemaVersion: "buildmarks-improvement-plan/v1" as const, simulation: true, strategy: "greedy-top-24",
    snapshotHash: report.reproduction.snapshotHash, evaluatedAt: report.profile.generatedAt,
    policy: report.policy, ...(report.projectPolicies ? { projectPolicies: report.projectPolicies } : {}),
    filters, actions, forecast: { profile: difference(report.profile.assessment.score, profile), repositories,
      targetReached: target === undefined ? null : (objective() ?? -1) >= target }
  };
  return { ...data, checksum: digest(data) };
}

export type ImprovementPlan = ReturnType<typeof planImprovements>;

function scope(report: EvaluationReport) {
  return digest({ selection: report.profile.selection, repositories: report.evaluations.map(repo => [
    repo.id, repo.repositoryKind.kind, repo.project?.policyHash,
    repo.trace!.decisions.filter(check => check.status === "unavailable").map(check => check.criterionId)
  ]).sort() });
}

export function reviewImprovements(plan: ImprovementPlan, baseline: ObservationSnapshot, latest: ObservationSnapshot,
  policies: Policies = {}) {
  const { checksum, ...data } = plan;
  if (data.schemaVersion !== "buildmarks-improvement-plan/v1" || digest(data) !== checksum ||
      data.snapshotHash !== digest(baseline)) throw new Error("Invalid plan or baseline snapshot");
  if (baseline.username.trim().toLowerCase() !== latest.username.trim().toLowerCase() ||
      (baseline.signalVisibility?.reportVisibility ?? "public-safe") !== (latest.signalVisibility?.reportVisibility ?? "public-safe") ||
      !latest.collectedAt || Date.parse(latest.collectedAt) <= Date.parse(plan.evaluatedAt)) {
    throw new Error("Use a later snapshot of the same account and visibility");
  }
  const original = { policy: plan.policy, ...(plan.projectPolicies ? { projectPolicies: plan.projectPolicies } : {}) };
  const aligned = replaySnapshot(baseline, { ...original, now: new Date(latest.collectedAt) });
  const comparable = plan.projectPolicies ? { policy: plan.policy,
    projectPolicies: { ...plan.projectPolicies, ignoreMissingRepositories: true } } : original;
  const current = replaySnapshot(latest, comparable);
  const revised = policies.policy || policies.projectPolicies ? replaySnapshot(latest, { ...comparable, ...policies }) : current;
  const byId = new Map(current.evaluations.map(repo => [repo.id, repo]));
  const sources = new Map(latest.repositories.map(repo => [repo.id, repo.observations]));
  const actions = plan.actions.map(({ repositoryId, action, criterionIds }) => {
    const repo = byId.get(repositoryId);
    const observations = sources.get(repositoryId);
    const item = observations?.[action === "examples" ? "codebaseShape" : action as keyof typeof observations];
    const checks = repo?.trace?.decisions.filter(check => criterionIds.includes(check.criterionId)) ?? [];
    const present = item?.state === "observed" && (typeof item.value === "object" && item.value !== null
      ? item.value.exampleFileCount > 0 : item.value === true);
    const status = !repo || repositoryId.startsWith("private:") || item?.state !== "observed" ||
      checks.length !== criterionIds.length || checks.some(c => c.status === "unavailable" || c.status === "not-applicable")
      ? "unavailable" : !present ? "incomplete" : checks.every(c => c.status === "met") ? "completed" : "partial";
    return { repositoryId, action, status };
  });
  const prior = new Map(aligned.evaluations.map(repo => [repo.id, repo]));
  const updated = new Map(revised.evaluations.map(repo => [repo.id, repo]));
  const repositories = plan.forecast.repositories.map(({ id, common, project }) => {
    const before = prior.get(id);
    const after = byId.get(id);
    const changed = updated.get(id);
    if (!before || !after || !changed || id.startsWith("private:")) return { id, comparable: false };
    const comparable = before.repositoryKind.kind === after.repositoryKind.kind &&
      before.project?.policyHash === after.project?.policyHash &&
      before.trace!.decisions.every((check, index) =>
        (check.status === "unavailable") === (after.trace!.decisions[index]?.status === "unavailable"));
    return { id, comparable,
      timeEffect: { common: difference(common.before, before.assessment.score),
        project: difference(project.before, before.project?.assessment.score ?? null) },
      observed: comparable ? { common: difference(before.assessment.score, after.assessment.score),
        project: difference(before.project?.assessment.score ?? null, after.project?.assessment.score ?? null) } : null,
      policyEffect: { common: difference(after.assessment.score, changed.assessment.score),
        project: difference(after.project?.assessment.score ?? null, changed.project?.assessment.score ?? null) }
    };
  });
  const scopeChanged = scope(aligned) !== scope(current);
  const observed = difference(aligned.profile.assessment.score, current.profile.assessment.score);
  return { schemaVersion: "buildmarks-improvement-review/v1", planChecksum: checksum, actions,
    counts: Object.fromEntries(["completed", "partial", "incomplete", "unavailable"].map(status =>
      [status, actions.filter(item => item.status === status).length])),
    forecast: plan.forecast, repositories, scopeChanged,
    timeEffect: difference(plan.forecast.profile.before, aligned.profile.assessment.score),
    observed: scopeChanged ? { ...observed, delta: null } : observed,
    policyEffect: difference(current.profile.assessment.score, revised.profile.assessment.score) };
}
