import { createHash } from "node:crypto";
import { buildmarksVersion } from "../shared/version.js";
import type { ObservationSnapshot } from "../snapshot/snapshot.js";
import type { EvaluationReport } from "./report.js";

export interface Reproduction {
  engineVersion: string;
  evaluatedAt: string;
  includeTrace: boolean;
  maxRepositories: number;
  snapshotHash: string;
  policyHash: string;
  projectPoliciesHash?: string;
  resultHash: string;
}

export type RecordedReport = EvaluationReport & { reproduction: Reproduction };

// Sort object keys recursively. Preserve array order and JSON's string/number encoding.
export function digest(value: unknown): string {
  const json = JSON.stringify(value, (_, item) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return item;
    const sorted = Object.create(null);
    for (const key of Object.keys(item).sort()) sorted[key] = item[key];
    return sorted;
  });
  return "sha256:" + createHash("sha256").update(json).digest("hex");
}

export function recordEvaluation(snapshot: ObservationSnapshot, report: EvaluationReport,
  includeTrace: boolean): RecordedReport {
  const settings = {
    engineVersion: buildmarksVersion,
    evaluatedAt: report.profile.generatedAt,
    includeTrace,
    maxRepositories: report.profile.selection.displayLimit,
    snapshotHash: digest(snapshot),
    policyHash: digest(report.policy),
    ...(report.projectPolicies ? { projectPoliciesHash: digest(report.projectPolicies) } : {})
  };
  const resultHash = digest({ ...report, reproduction: settings });
  return { ...report, reproduction: { ...settings, resultHash } };
}
