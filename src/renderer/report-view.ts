import type { EvaluationReport, RepositoryEvaluation } from "../evaluation/report.js";
import type { UserSignalReport, SignalDimension } from "../shared/types.js";

export function reportView({ profile, evaluations, views }: EvaluationReport) {
  const byId = new Map(evaluations.map(repo => [repo.id, repo]));
  const topRepos = views.featuredRepositoryIds.map(id => {
    const repo = byId.get(id);
    if (!repo) throw new Error("Unknown featured repository");
    return repo;
  });
  const highlights = new Set(profile.highlightIds);
  const evidenceLedger = evaluations.flatMap(repo => repo.evidence);
  const dimensions: Partial<Record<SignalDimension, number>> = {};
  for (const [key, area] of Object.entries(profile.dimensions)) {
    if (area.score !== null) dimensions[key as SignalDimension] = area.score;
  }
  return { ...profile, dimensions, dimensionAssessments: profile.dimensions,
    overall: profile.assessment.score, coverage: profile.assessment.coverage, topRepos,
    evidenceLedger, evidence: evidenceLedger.filter(item => highlights.has(item.id)) };
}

export type ProfileView = UserSignalReport | ReturnType<typeof reportView>;
export type RepositoryView = UserSignalReport["topRepos"][number] | RepositoryEvaluation;
