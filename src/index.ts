export type { ObservationStatus, MeasurementState } from "./collector/measurement.js";
export type { ActivitySummary } from "./collector/activity.js";
export type { CollectionLevel, DeliveryReport, DeliveryRecord } from "./collector/delivery.js";
export { exportReport, type ReportMode } from "./evaluation/export.js";
export { planImprovements, reviewImprovements, type ImprovementPlan, type PlanOptions } from "./evaluation/plan.js";
export { simulateImprovements } from "./evaluation/simulation.js";
export type { Improvement } from "./evaluation/improvements.js";
import { collectPublicGitHubProfile, collectOwnerSuppliedGitHubProfile,
  type CollectPublicGitHubProfileOptions } from "./collector/github-client.js";
import { snapshotFromCollected } from "./snapshot/snapshot.js";

export { planRefresh, refreshGitHub, type RefreshOptions } from "./collector/refresh.js";
export { buildmarksVersion } from "./shared/version.js";
export { scoringMethodologyVersion, type MeasurementScope, type ScoreAssessment, type DimensionAssessment } from "./shared/types.js";
export { defaultGitHubCollectorPolicy, privateLocalGitHubCollectorPolicy, type GitHubCollectorPolicy } from "./collector/policy.js";
export { GitHubCollectorError, type CollectPublicGitHubProfileOptions, type GitHubCollectorFetch } from "./collector/github-client.js";
export { createGitHubRequestLimiter } from "./collector/request-limiter.js";
export { renderFallbackCard, type RenderCardOptions } from "./renderer/svg.js";
export { parseSnapshot, importLegacyProfile, type Observation, type ObservationSnapshot, type RepositorySnapshot } from "./snapshot/snapshot.js";
export { officialProjectPolicies, defaultProjectPolicies, type ProjectDimension, type ProjectPolicy,
  type ProjectPolicySet, type ProjectAssessment } from "./evaluation/project-policy.js";
export { defaultPolicy, type EvaluationPolicy } from "./evaluation/policy.js";
export { evaluateSnapshot, renderUserSignalCard, renderStaticReportHtml, type EvaluationOptions,
  type EvidenceRecord, type EvaluationReport, type ProfileEvaluation, type RepositoryEvaluation } from "./evaluation/report.js";
export type { CriterionDecision, EvaluationTrace } from "./evaluation/trace.js";
export type { RecordedReport, Reproduction } from "./evaluation/digest.js";
export { replaySnapshot, verifyEvaluation, verifyEvaluationDetailed, type DetailedVerificationResult, type VerificationPolicies, type VerificationResult } from "./evaluation/replay.js";
export { comparePolicies, type ComparisonOptions, type PolicyComparison } from "./evaluation/comparison.js";
export { renderPolicyComparisonHtml } from "./reporter/comparison.js";
export { analyzeHistory, updateHistory, type HistoryReport } from "./evaluation/history.js";
export { renderHistoryHtml } from "./reporter/history.js";
export { renderProjectPolicyCard, renderHistoryCard } from "./renderer/svg.js";
export { migrateLegacyInput } from "./migration/legacy-v0.js";

export async function collectGitHubSnapshot({ username, privateLocal, ...options }:
  CollectPublicGitHubProfileOptions & { username: string; privateLocal?: boolean }) {
  const collect = privateLocal ? collectOwnerSuppliedGitHubProfile : collectPublicGitHubProfile;
  return snapshotFromCollected(await collect(username, options));
}
