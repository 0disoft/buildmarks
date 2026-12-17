import { projectChange, type ProjectPolicySet } from "./project-policy.js";
import { signalDimensions, type ScoreAssessment, type DimensionAssessment } from "../shared/types.js";
import { replaySnapshot } from "./replay.js";
import type { ObservationSnapshot } from "../snapshot/snapshot.js";
import { defaultPolicy, type EvaluationPolicy } from "./policy.js";
import type { RecordedReport } from "./digest.js";

export interface ComparisonOptions {
  before?: EvaluationPolicy;
  beforeProjects?: ProjectPolicySet;
  afterProjects?: ProjectPolicySet;
  after: EvaluationPolicy;
  now?: Date;
}

function change(before: number | null, after: number | null) {
  return { before, after, delta: before === null || after === null ? null : after - before };
}

function dimensions(before: Record<string, ScoreAssessment>, after: Record<string, ScoreAssessment>) {
  return signalDimensions.map(id => ({
    id, ...change(before[id]!.score, after[id]!.score),
    beforeApplicability: before[id]!.applicability, afterApplicability: after[id]!.applicability
  }));
}

function changedChecks(before: DimensionAssessment, after: DimensionAssessment) {
  const first = new Set(before.criteria.map(item => item.criterionId));
  const second = new Set(after.criteria.map(item => item.criterionId));
  return [
    ...before.criteria.filter(item => !second.has(item.criterionId)).map(item => ({ ...item, action: "removed" as const })),
    ...after.criteria.filter(item => !first.has(item.criterionId)).map(item => ({ ...item, action: "added" as const }))
  ].map(({ action, criterionId, observed, applicability, pointsAwarded, pointsAvailable }) =>
    ({ action, criterionId, observed, applicability, pointsAwarded, pointsAvailable }));
}

function describe(report: RecordedReport) {
  return { policy: report.policy, reproduction: report.reproduction, status: report.profile.resultStatus };
}

export function comparePolicies(snapshot: ObservationSnapshot, options: ComparisonOptions) {
  if (!options.after) throw new Error("Supply an after policy");
  const settings = { includeTrace: false, ...(options.now === undefined ? {} : { now: options.now }) };
  const before = replaySnapshot(snapshot, { ...settings, ...(options.beforeProjects ? { projectPolicies: options.beforeProjects } : {}), policy: options.before ?? defaultPolicy });
  const after = replaySnapshot(snapshot, { ...settings, ...(options.afterProjects ? { projectPolicies: options.afterProjects } : {}), policy: options.after });
  const byId = new Map(after.evaluations.map(item => [item.id, item]));
  const evaluations = before.evaluations.map(left => {
    const right = byId.get(left.id)!;
    return {
      project: projectChange(left, right),
      id: left.id, owner: left.owner, name: left.name,
      overall: change(left.assessment.score, right.assessment.score),
      dimensions: dimensions(left.dimensions, right.dimensions).map(row => {
        const previous = left.dimensions[row.id]!;
        const current = right.dimensions[row.id]!;
        return { ...row, checks: changedChecks(previous, current),
          beforeCap: previous.presenceOnlyCapApplied, afterCap: current.presenceOnlyCapApplied };
      })
    };
  });
  return {
    schemaVersion: "buildmarks-comparison/v1" as const,
    snapshotId: snapshot.snapshotId,
    methodologyVersion: before.methodologyVersion,
    username: before.profile.username,
    visibility: before.profile.signalVisibility?.reportVisibility ?? "public-safe",
    evaluatedAt: before.profile.generatedAt,
    before: describe(before), after: describe(after),
    overall: change(before.profile.assessment.score, after.profile.assessment.score),
    dimensions: dimensions(before.profile.dimensions, after.profile.dimensions).map(row => ({
      ...row,
      beforeWeight: before.policy.dimensions.find(item => item.id === row.id)!.weight,
      afterWeight: after.policy.dimensions.find(item => item.id === row.id)!.weight
    })),
    evaluations
  };
}

export type PolicyComparison = ReturnType<typeof comparePolicies>;
