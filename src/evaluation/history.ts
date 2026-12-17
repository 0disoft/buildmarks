import { repositoryIdentityKey } from "../shared/repository-identity.js";
import { aggregateScoreAssessments } from "../scoring/assessment.js";
import { signalDimensions, type CriterionAssessment, type SignalDimension } from "../shared/types.js";
import type { ObservationSnapshot } from "../snapshot/snapshot.js";
import { compilePolicy, defaultPolicy, type EvaluationPolicy } from "./policy.js";
import { parseInstant, replaySnapshot } from "./replay.js";
import type { RepositoryEvaluation } from "./report.js";
import type { RecordedReport } from "./digest.js";

function scoreChange(before: number | null, after: number | null) {
  return { before, after, delta: before === null || after === null ? null : after - before };
}

function state(item: CriterionAssessment): "met" | "unmet" | "not-applicable" | "unavailable" {
  if (item.observed === null) return item.applicability === "not-applicable" ? "not-applicable" : "unavailable";
  return item.observed ? "met" : "unmet";
}

function transitions(before: RepositoryEvaluation, after: RepositoryEvaluation, original?: RepositoryEvaluation) {
  return signalDimensions.flatMap(dimension => {
    const previous = before.dimensions[dimension]!.criteria;
    const originalStates = new Map(original?.dimensions[dimension]!.criteria.map(item => [item.criterionId, state(item)]));
    const current = new Map(after.dimensions[dimension]!.criteria.map(item => [item.criterionId, item]));
    return previous.flatMap(item => {
      const left = state(item);
      const right = state(current.get(item.criterionId)!);
      if (left === right) return [];
      let kind: "applicability" | "coverage" | "resolved" | "regressed" | "maintained";
      if (left === "not-applicable" || right === "not-applicable") kind = "applicability";
      else if (left === "unavailable" || right === "unavailable") kind = "coverage";
      else if (originalStates.get(item.criterionId) === right) kind = "maintained";
      else kind = right === "met" ? "resolved" : "regressed";
      return [{ dimension, criterionId: item.criterionId, before: left, after: right, kind }];
    });
  });
}

function summarize(repos: RepositoryEvaluation[], weights: Record<SignalDimension, number>) {
  const areas = signalDimensions.map(id =>
    aggregateScoreAssessments(repos.map(repo => repo.dimensions[id]!)));
  const overall = aggregateScoreAssessments(areas, signalDimensions.map(id => weights[id]));
  return { overall: overall.score, areas };
}

function point(report: RecordedReport) {
  return {
    snapshotId: report.snapshotId, collectedAt: report.profile.generatedAt,
    snapshotHash: report.reproduction.snapshotHash, score: report.profile.assessment.score,
    status: report.profile.resultStatus, selection: report.profile.selection,
    privateCount: report.evaluations.filter(repo => repo.signalVisibility?.privateRepositoriesIncluded).length
  };
}

function publicProjects(report: RecordedReport) {
  return new Map(report.evaluations.filter(repo => !repo.signalVisibility?.privateRepositoriesIncluded)
    .map(repo => [repo.id, repo]));
}

function unmatched(left: Map<string, RepositoryEvaluation>, right: Map<string, RepositoryEvaluation>) {
  return [...left.values()].filter(item => !right.has(item.id)).map(({ id, owner, name }) => ({ id, owner, name }));
}

function interval(previous: RecordedReport, aligned: RecordedReport, current: RecordedReport,
  weights: Record<SignalDimension, number>) {
  const old = publicProjects(previous);
  const baseline = publicProjects(aligned);
  const latest = publicProjects(current);
  const left: RepositoryEvaluation[] = [];
  const right: RepositoryEvaluation[] = [];
  const projects = [];
  for (const [id, after] of latest) {
    const before = baseline.get(id);
    if (!before) continue;
    const original = old.get(id)!;
    const checks = transitions(before, after, original);
    const kindChanged = before.repositoryKind.kind !== after.repositoryKind.kind;
    const comparable = !kindChanged && !checks.some(check => check.kind === "coverage" || check.kind === "applicability")
      && before.assessment.score !== null && after.assessment.score !== null;
    if (comparable) {
      left.push(before);
      right.push(after);
    }
    const previousName = original.owner + "/" + original.name;
    const name = after.owner + "/" + after.name;
    const scores = scoreChange(before.assessment.score, after.assessment.score);
    projects.push({
      id, name, previousName, renamed: previousName !== name,
      identity: id.startsWith("github:") ? "github" as const : "local" as const,
      beforeKind: before.repositoryKind.kind, afterKind: after.repositoryKind.kind, comparable,
      overall: comparable ? scores : { ...scores, delta: null },
      timeEffect: scoreChange(original.assessment.score, before.assessment.score),
      timeChecks: transitions(original, before), checks
    });
  }
  const start = summarize(left, weights);
  const end = summarize(right, weights);
  const changes = projects.flatMap(repo => repo.checks);
  return {
    from: previous.profile.generatedAt, to: current.profile.generatedAt,
    previousSnapshotId: previous.snapshotId, currentSnapshotId: current.snapshotId,
    comparableCount: left.length,
    overall: scoreChange(start.overall, end.overall),
    dimensions: signalDimensions.map((id, index) => ({
      id, ...scoreChange(start.areas[index]!.score, end.areas[index]!.score)
    })),
    resolved: changes.filter(item => item.kind === "resolved").length,
    regressed: changes.filter(item => item.kind === "regressed").length,
    timeChanges: projects.reduce((sum, item) => sum + item.timeChecks.length, 0),
    newlyObserved: unmatched(latest, old), noLongerObserved: unmatched(old, latest),
    projects
  };
}

export function analyzeHistory(snapshots: readonly ObservationSnapshot[], policy: EvaluationPolicy = defaultPolicy) {
  const first = snapshots[0];
  if (!first) throw new Error("History requires at least one snapshot");
  const visibility = first.signalVisibility?.reportVisibility ?? "public-safe";
  const { weights } = compilePolicy(policy);
  const seen = new Set<string>();
  const ordered = snapshots.map(snapshot => {
    if (snapshot.username.trim().toLowerCase() !== first.username.trim().toLowerCase() ||
        (snapshot.signalVisibility?.reportVisibility ?? "public-safe") !== visibility) {
      throw new Error("History requires the same account and visibility");
    }
    for (const repo of snapshot.repositories) {
      if (repo.id.startsWith("local:") && repo.id !== "local:" + repositoryIdentityKey(repo.owner, repo.name)) {
        throw new Error("Local history requires a matching owner and name");
      }
    }
    if (!snapshot.collectedAt) throw new Error("History requires dated snapshots");
    if (seen.has(snapshot.snapshotId)) throw new Error("Duplicate snapshot ID");
    seen.add(snapshot.snapshotId);
    return { snapshot, time: parseInstant(snapshot.collectedAt).getTime() };
  }).sort((a, b) => a.time - b.time);
  const settings = { policy, includeTrace: false };
  let prior = ordered[0]!.snapshot;
  let previous = replaySnapshot(prior, settings);
  const points = [point(previous)];
  const intervals = [];
  for (const { snapshot, time } of ordered.slice(1)) {
    if (time === Date.parse(previous.profile.generatedAt)) throw new Error("Conflicting collection times");
    const current = replaySnapshot(snapshot, settings);
    const aligned = replaySnapshot(prior, { ...settings, now: new Date(time) });
    intervals.push(interval(previous, aligned, current, weights));
    points.push(point(current));
    prior = snapshot;
    previous = current;
  }
  return {
    schemaVersion: "buildmarks-history/v1" as const, username: previous.profile.username, visibility,
    engineVersion: previous.reproduction.engineVersion, methodologyVersion: previous.methodologyVersion,
    policy: previous.policy, policyHash: previous.reproduction.policyHash, points, intervals
  };
}

export type HistoryReport = ReturnType<typeof analyzeHistory>;
