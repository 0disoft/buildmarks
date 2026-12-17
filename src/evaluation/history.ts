import { projectChange, type ProjectPolicySet } from "./project-policy.js";
import { repositoryIdentityKey } from "../shared/repository-identity.js";
import { aggregateScoreAssessments } from "../scoring/assessment.js";
import { signalDimensions, type CriterionAssessment, type SignalDimension } from "../shared/types.js";
import type { ObservationSnapshot } from "../snapshot/snapshot.js";
import { compilePolicy, defaultPolicy, type EvaluationPolicy } from "./policy.js";
import { parseInstant, replayTime } from "./replay.js";
import { scoreDetails, scoreSnapshot, type RepositoryEvaluation } from "./report.js";
import { buildmarksVersion } from "../shared/version.js";
import { scoringMethodologyVersion } from "../shared/types.js";
import { digest } from "./digest.js";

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

function historyScore(snapshot: ObservationSnapshot, policy: EvaluationPolicy, now: Date, projectPolicies?: ProjectPolicySet) {
  const options = { policy, now, ...(projectPolicies ? { projectPolicies } : {}) };
  replayTime(snapshot, options);
  const context = scoreSnapshot(snapshot, options);
  const { username, generatedAt, resultStatus, selection, assessment } = context.profile;
  return {
    snapshotId: snapshot.snapshotId, snapshotHash: digest(snapshot), policy,
    profile: { username, generatedAt, resultStatus, selection,
      score: resultStatus === "unavailable" ? null : assessment.score },
    evaluations: context.evaluated.map(({ input, scored }) =>
      scoreDetails(context.snapshots.get(input)!.id, scored, input, context))
  };
}

type HistoryScore = ReturnType<typeof historyScore>;

function point(report: HistoryScore) {
  return {
    snapshotId: report.snapshotId, collectedAt: report.profile.generatedAt,
    snapshotHash: report.snapshotHash, score: report.profile.score,
    status: report.profile.resultStatus, selection: report.profile.selection,
    privateCount: report.evaluations.filter(repo => repo.signalVisibility?.privateRepositoriesIncluded).length
  };
}

function publicProjects(report: HistoryScore) {
  return new Map(report.evaluations.filter(repo => !repo.signalVisibility?.privateRepositoriesIncluded)
    .map(repo => [repo.id, repo]));
}

function unmatched(left: Map<string, RepositoryEvaluation>, right: Map<string, RepositoryEvaluation>) {
  return [...left.values()].filter(item => !right.has(item.id)).map(({ id, owner, name }) => ({ id, owner, name }));
}

function interval(previous: HistoryScore, aligned: HistoryScore, current: HistoryScore,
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
      project: projectChange(before, after),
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

type Point = ReturnType<typeof point>;
type Interval = ReturnType<typeof interval>;
function maintenance(days: number, ordered: { snapshot: ObservationSnapshot; time: number }[], intervals: Interval[]) {
  const latest = ordered.at(-1)!;
  const cutoff = latest.time - days * 86400000;
  const periods = intervals.filter(item => Date.parse(item.from) >= cutoff);
  const previous = intervals.filter(item => Date.parse(item.from) >= cutoff - days * 86400000 && Date.parse(item.to) <= cutoff);
  const prior = periods.length && previous.length ? {
    from: previous[0]!.from, to: previous.at(-1)!.to, intervals: previous.length,
    resolved: previous.reduce((n, item) => n + item.resolved, 0),
    regressed: previous.reduce((n, item) => n + item.regressed, 0)
  } : null;
  const recovered = new Set<string>();
  const compared = new Set<string>();
  const releases = new Set<string>();
  const lastRuns = new Map<string, { observedAt: number; conclusion: string }>();
  let releaseSources = 0;
  for (const { snapshot, time } of ordered) {
    if (time < cutoff) continue;
    for (const record of snapshot.delivery?.repositories ?? []) {
      const id = record.repositoryId;
      const conclusion = record.ci?.latestConclusion;
      const observedAt = Date.parse(record.observedTimes?.ci ?? record.observedAt);
      const last = lastRuns.get(id);
      if (conclusion && observedAt >= cutoff && (!last || observedAt > last.observedAt)) {
        if (last) compared.add(id);
        if (last?.conclusion === "failure" && conclusion === "success") recovered.add(id);
        lastRuns.set(id, { observedAt, conclusion });
      }
      if (record.releases?.stablePublishedAt) {
        releaseSources++;
        for (const date of record.releases.stablePublishedAt) {
          if (Date.parse(date) > cutoff && Date.parse(date) <= latest.time) releases.add(id + "/" + date);
        }
      }
    }
  }
  const records = latest.snapshot.delivery?.repositories ?? [];
  const checkedIssues = records.reduce((sum, item) => sum + (item.activity?.issues.checked ?? 0), 0);
  const count = latest.snapshot.repositories.length;
  return {
    days, asOf: latest.snapshot.collectedAt!, repositories: count, intervals: periods.length,
    from: periods[0]?.from ?? null, prior,
    newlyObserved: periods.length ? periods.reduce((n, item) => n + item.newlyObserved.length, 0) : null,
    maintained: periods.length ? periods.reduce((n, item) => n + item.projects.reduce((total, project) =>
      total + project.checks.filter(check => check.kind === "maintained").length, 0), 0) : null,
    resolved: periods.length ? periods.reduce((n, item) => n + item.resolved, 0) : null,
    regressed: periods.length ? periods.reduce((n, item) => n + item.regressed, 0) : null,
    ciCompared: compared.size, ciRecovered: compared.size ? recovered.size : null,
    stableReleases: releaseSources ? releases.size : null, checkedIssues,
    longUnanswered: checkedIssues ? records.reduce((sum, item) => sum + (item.activity?.issues.longUnanswered ?? 0), 0) : null,
    unavailable: count - records.filter(item => item.activity && !item.unavailable.length).length
  };
}

interface HistoryCache {
  scope: string;
  points: Point[];
  intervals: Interval[];
  last: HistoryScore;
}

function readCache(raw: string | undefined, scope: string): HistoryCache | undefined {
  if (!raw) return;
  try {
    const { data, checksum } = JSON.parse(raw) as { data: HistoryCache; checksum: string };
    if (data.scope === scope && digest(data) === checksum && data.points.length === data.intervals.length + 1 &&
        data.last.snapshotHash === data.points.at(-1)?.snapshotHash) return data;
  } catch {
    // A damaged cache is disposable. Snapshot validation is independent.
  }
}

export function analyzeHistory(snapshots: readonly ObservationSnapshot[], policy: EvaluationPolicy = defaultPolicy, projectPolicies?: ProjectPolicySet) {
  return calculateHistory(snapshots, policy, undefined, projectPolicies).report;
}

export function updateHistory(snapshots: readonly ObservationSnapshot[], policy: EvaluationPolicy = defaultPolicy, cache?: string, projectPolicies?: ProjectPolicySet) {
  const { report, stats, last, scope } = calculateHistory(snapshots, policy, cache, projectPolicies);
  const data: HistoryCache = { scope, points: report.points, intervals: report.intervals, last };
  return { report, stats, cache: JSON.stringify({ data, checksum: digest(data) }) };
}

function calculateHistory(snapshots: readonly ObservationSnapshot[], policy: EvaluationPolicy, cache?: string, projectPolicies?: ProjectPolicySet) {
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
  const policyHash = digest(policy);
  const scope = digest({ format: 2, policyHash, projectPolicies, buildmarksVersion, scoringMethodologyVersion, visibility,
    account: first.username.trim().toLowerCase() });
  const saved = readCache(cache, scope);
  const priorPoints = new Map(saved?.points.map(item => [item.snapshotHash, item]));
  const priorIntervals = new Map(saved?.intervals.map((item, index) =>
    [saved!.points[index]!.snapshotHash + saved!.points[index + 1]!.snapshotHash, item]));
  const stats = { evaluations: 0, reusedIntervals: 0 };
  const points: Point[] = [];
  const intervals: Interval[] = [];
  let previous: HistoryScore | undefined;
  function evaluate(snapshot: ObservationSnapshot, time: number) {
    stats.evaluations++;
    return historyScore(snapshot, policy, new Date(time), projectPolicies);
  }
  for (const [index, { snapshot, time }] of ordered.entries()) {
    const prior = ordered[index - 1];
    if (prior?.time === time) throw new Error("Conflicting collection times");
    const hash = saved ? digest(snapshot) : "";
    const cachedPoint = priorPoints.get(hash);
    const cachedInterval = prior && priorIntervals.get(points[index - 1]!.snapshotHash + hash);
    let current = saved?.last.snapshotHash === hash ? saved.last : undefined;
    if (!cachedPoint || (prior && !cachedInterval) || index === ordered.length - 1) {
      current ??= evaluate(snapshot, time);
    }
    if (cachedInterval) {
      intervals.push(cachedInterval);
      stats.reusedIntervals++;
    } else if (prior) {
      const original = previous ?? evaluate(prior.snapshot, prior.time);
      intervals.push(interval(original, evaluate(prior.snapshot, time), current!, weights));
    }
    points.push(cachedPoint ?? point(current!));
    previous = current;
  }
  const last = previous!;
  const report = {
    schemaVersion: "buildmarks-history/v1" as const, username: last.profile.username, visibility,
    engineVersion: buildmarksVersion, methodologyVersion: scoringMethodologyVersion,
    policy: last.policy, policyHash, points, intervals,
    ...(visibility === "public-safe" ? { maintenance: [7, 30].map(days => maintenance(days, ordered, intervals)) } : {})
  };
  return { report, last, scope, stats };
}

export type HistoryReport = ReturnType<typeof analyzeHistory>;
