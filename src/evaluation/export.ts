import type { EvaluationReport } from "./report.js";
import { signalDimensions } from "../shared/types.js";

export type ReportMode = "full" | "standard" | "summary" | "archive";

export function reportMode(value = "full"): ReportMode {
  if (value === "full" || value === "standard" || value === "summary" || value === "archive") return value;
  throw new Error("Expected report mode full, standard, summary or archive");
}

export function exportReport(report: EvaluationReport, mode: ReportMode = "full") {
  if (reportMode(mode) === "full") return report;
  const { profile, reproduction } = report;
  const base = {
    schemaVersion: "buildmarks-export/v1" as const, mode, snapshotId: report.snapshotId,
    methodologyVersion: report.methodologyVersion, username: profile.username, generatedAt: profile.generatedAt,
    visibility: profile.signalVisibility?.reportVisibility ?? "public-safe",
    assessment: profile.assessment, dimensions: profile.dimensions, selection: profile.selection,
    status: profile.resultStatus, limitations: profile.limitations
  };
  if (mode === "summary") return base;
  const indices = new Map<string, number>();
  const definitions: { id: string; dimension: string; basis: string }[] = [];
  const projects = report.evaluations.map(repo => {
    const checks = signalDimensions.flatMap(key => repo.dimensions[key]!.criteria.map(item => {
      let index = indices.get(item.criterionId);
      if (index === undefined) {
        index = definitions.length;
        indices.set(item.criterionId, index);
        definitions.push({ id: item.criterionId, dimension: key, basis: item.basis });
      }
      return [index, item.applicability, item.observed, item.pointsAwarded, item.pointsAvailable] as const;
    }));
    return {
      id: repo.id, owner: repo.owner, name: repo.name, kind: repo.repositoryKind.kind,
      assessment: repo.assessment, checks,
      ...(repo.project ? { project: { policyId: repo.project.policyId, policyHash: repo.project.policyHash,
        assessment: repo.project.assessment } } : {})
    };
  });
  const shared = { ...base, definitions, projects, views: report.views, ...(report.delivery ? { delivery: report.delivery } : {}) };
  if (mode === "standard") return { ...shared, improvements: report.improvements ?? [] };
  return { ...shared, policy: report.policy, projectPolicies: report.projectPolicies, sourceRecord: reproduction };
}
