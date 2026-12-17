import { prioritize, repositoryImprovements, type Improvement } from "./improvements.js";
import { measured } from "./measurement.js";
import { compileProjectPolicies, defaultProjectPolicies, type ProjectPolicySet, type ProjectAssessment } from "./project-policy.js";
import { recordEvaluation, type RecordedReport, type Reproduction } from "./digest.js";
import type { CriterionReuse } from "../scoring/assessment.js";
import { evaluateProfile } from "../scoring/score-user.js";
import { evaluatedGaps, traceEvaluation, type EvaluationTrace } from "./trace.js";
import { renderStaticReportHtml as renderHtml } from "../reporter/static-report.js";
import { renderUserSignalCard as renderCard, type RenderCardOptions } from "../renderer/svg.js";
import { profileFromSnapshot, type ObservationSnapshot } from "../snapshot/snapshot.js";
import { scoringMethodologyVersion, signalDimensions, type RepoSignalV2, type RepositoryInput,
  type DimensionAssessment, type ScoreAssessment, type UserSignalReportV2, type UserSignalGapsReport,
  type SignalType, type Evidence } from "../shared/types.js";
import { compilePolicy, defaultPolicy, type EvaluationPolicy } from "./policy.js";

export type EvidenceRecord = Evidence & { id: string; repositoryId: string };
export interface RepositoryEvaluation extends Omit<RepoSignalV2, "overall" | "dimensions" | "weight" | "evidence" | "evidenceLedger"> {
  id: string;
  dimensions: Record<string, DimensionAssessment>;
  evidence: EvidenceRecord[];
  trace?: EvaluationTrace;
  project?: ProjectAssessment;
}
export interface ProfileEvaluation extends Omit<UserSignalReportV2,
  "overall" | "dimensions" | "dimensionAssessments" | "topRepos" | "signalType" | "evidenceLedger" | "evidence" | "confidence" | "coverage"> {
  dimensions: Record<string, ScoreAssessment>;
  signalType: SignalType | null;
  highlightIds: string[];
}
export interface EvaluationReport {
  delivery?: import("../collector/delivery.js").DeliveryReport;
  reproduction?: Reproduction;
  version: 2;
  schemaVersion: "buildmarks-report/v2";
  methodologyVersion: string;
  snapshotId: string;
  policy: EvaluationPolicy;
  projectPolicies?: ProjectPolicySet;
  profile: ProfileEvaluation;
  evaluations: RepositoryEvaluation[];
  views: { featuredRepositoryIds: string[] };
  gaps: UserSignalGapsReport;
  improvements?: Improvement[];
}

export interface EvaluationOptions {
  policy?: EvaluationPolicy;
  projectPolicies?: ProjectPolicySet;
  includeTrace?: boolean;
  maxRepositories?: number;
  now?: Date;
}

export function evaluateSnapshot(snapshot: ObservationSnapshot, options: EvaluationOptions = {}): RecordedReport {
  return evaluateWithReuse(snapshot, options);
}

export function scoreSnapshot(snapshot: ObservationSnapshot, options: EvaluationOptions,
  cached?: ReadonlyMap<string, CriterionReuse>, priorAreas?: Record<string, ScoreAssessment>) {
  const input = profileFromSnapshot(snapshot);
  const snapshots = new Map(input.repositories.map((repo, index) => [repo, snapshot.repositories[index]!]));
  const reuse = new Map<RepositoryInput, CriterionReuse>();
  if (cached) {
    for (const [repo, source] of snapshots) {
      const entry = cached.get(source.id);
      if (entry) reuse.set(repo, entry);
    }
  }
  const policy = options.policy ?? defaultPolicy;
  const projectPolicies = options.projectPolicies === undefined && policy.id === defaultPolicy.id
    ? defaultProjectPolicies : options.projectPolicies;
  const assessProject = projectPolicies === undefined ? undefined :
    compileProjectPolicies(projectPolicies, new Set(snapshot.repositories.map(repo => repo.id)));
  const compiled = compilePolicy(policy);
  const result = evaluateProfile(input, {
    ...compiled,
    ...(options.now ? { now: options.now } : {}),
    ...(options.maxRepositories === undefined ? {} : { maxRepositories: options.maxRepositories })
  }, reuse, priorAreas);
  const scoring = { ...compiled, now: new Date(result.profile.generatedAt) };
  return { ...result, snapshots, policy, projectPolicies, assessProject, scoring };
}

// History and simulations need decisions and project totals but no published evidence or suggestions.
export function scoreDetails(id: string, scored: RepoSignalV2, input: RepositoryInput,
  context: ReturnType<typeof scoreSnapshot>): RepositoryEvaluation {
  const { dimensions, overall, evidenceLedger, evidence, weight, ...result } = scored;
  const repo: RepositoryEvaluation = { ...result, id, evidence: [],
    dimensions: Object.fromEntries(signalDimensions.map(key => [key, dimensions[key].assessment])) };
  if (context.assessProject) repo.project = context.assessProject(repo, input, context.scoring.now);
  return repo;
}

export function evaluateWithReuse(snapshot: ObservationSnapshot, options: EvaluationOptions,
  cached?: ReadonlyMap<string, CriterionReuse>, priorAreas?: Record<string, ScoreAssessment>, legacyActions = false): RecordedReport {
  const { profile, evaluated, displayed, snapshots, policy, projectPolicies, assessProject, scoring } =
    scoreSnapshot(snapshot, options, cached, priorAreas);
  function withScope(score: ScoreAssessment, areas: Record<string, ScoreAssessment>, provisional = false) {
    return measured(score, policy.dimensions.map(({ id, weight }) => ({ id, weight, assessment: areas[id]! })), provisional);
  }
  const highlights = new Set(profile.evidence);
  const highlightIds: string[] = [];
  const improvements: Improvement[] = [];
  const evaluations = evaluated.map(({ input: repository, scored }): RepositoryEvaluation => {
    const source = snapshots.get(repository)!;
    const id = source.id;
    const { dimensions, overall, evidenceLedger, evidence, weight, ...result } = scored;
    const evidenceByCriterion = new Map<string, string>();
    const records = evidenceLedger.map(item => {
      const evidenceId = JSON.stringify([snapshot.snapshotId, id, item.criterionId]);
      evidenceByCriterion.set(item.criterionId!, evidenceId);
      if (highlights.has(item)) highlightIds.push(evidenceId);
      return { ...item, repositoryId: id, id: evidenceId };
    });
    const assessments: Record<string, DimensionAssessment> = {};
    for (const dimension of signalDimensions) {
      const assessment = dimensions[dimension].assessment;
      for (const criterion of assessment.criteria) {
        const evidenceId = evidenceByCriterion.get(criterion.criterionId);
        criterion.evidenceIds = evidenceId ? [evidenceId] : [];
      }
      assessments[dimension] = assessment;
    }
    const evaluation: RepositoryEvaluation = { ...result, id, assessment: withScope(result.assessment, assessments), dimensions: assessments, evidence: records };
    if (assessProject) evaluation.project = assessProject(evaluation, repository, scoring.now);
    evaluation.trace = traceEvaluation(evaluation, source, repository, legacyActions ? undefined : scoring.now);
    improvements.push(...repositoryImprovements(evaluation, repository, scoring, legacyActions ? undefined : assessProject));
    return evaluation;
  });
  const byId = new Map(evaluations.map(item => [item.id, item]));
  const featuredRepositoryIds = displayed.map(item => snapshots.get(item.input)!.id);
  const gaps = evaluatedGaps(profile, featuredRepositoryIds.map(id => byId.get(id)!));
  if (options.includeTrace === false) {
    for (const evaluation of evaluations) delete evaluation.trace;
  }
  const { overall, topRepos, dimensions, dimensionAssessments, signalType, evidenceLedger,
    confidence, coverage, evidence, persona, ...summary } = profile;
  const unavailable = summary.resultStatus === "unavailable" || summary.assessment.score === null;
  if (snapshot.collectedAt) {
    const collectedAt = Date.parse(snapshot.collectedAt);
    let earliest = collectedAt;
    for (const repo of snapshot.repositories) {
      for (const observation of Object.values(repo.observations)) {
        if (observation?.state === "observed" && observation.observedAt) {
          const observedAt = Date.parse(observation.observedAt);
          if (observedAt < earliest) earliest = observedAt;
        }
      }
    }
    if (earliest < collectedAt) {
      summary.limitations.push(`Some observations predate this snapshot. Oldest observation: ${new Date(earliest).toISOString()}.`);
    }
  }
  if (policy.id !== defaultPolicy.id) {
    summary.limitations.push(`Custom evaluation policy ${policy.id} ${policy.version}.`);
  }
  if (unavailable) {
    summary.assessment = { ...summary.assessment, score: null, confidence: null, applicability: "unavailable" };
    summary.evidenceStatus = "insufficient";
    summary.resultStatus = "unavailable";
  }
  return recordEvaluation(snapshot, {
    version: 2, schemaVersion: "buildmarks-report/v2", methodologyVersion: scoringMethodologyVersion,
    ...(snapshot.delivery ? { delivery: structuredClone(snapshot.delivery) } : {}),
    snapshotId: snapshot.snapshotId, policy: structuredClone(policy),
    ...(projectPolicies ? { projectPolicies: structuredClone(projectPolicies) } : {}),
    profile: { ...summary,
      assessment: withScope(summary.assessment, dimensionAssessments, summary.resultStatus === "provisional"),
      dimensions: dimensionAssessments, highlightIds,
      signalType: unavailable ? null : signalType, ...(!unavailable && persona ? { persona } : {}) },
    evaluations,
    views: { featuredRepositoryIds },
    improvements: improvements.sort(prioritize),
    gaps
  }, options.includeTrace !== false);
}

export function renderUserSignalCard(report: EvaluationReport, options?: RenderCardOptions) {
  return renderCard(report, options);
}

export function renderStaticReportHtml(report: EvaluationReport) {
  return renderHtml(report);
}
