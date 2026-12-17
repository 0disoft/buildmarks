import { buildmarksVersion } from "../shared/version.js";
import type { ObservationSnapshot } from "../snapshot/snapshot.js";
import { evaluateSnapshot, type EvaluationOptions, type EvaluationReport } from "./report.js";
import { digest, type RecordedReport } from "./digest.js";

export function parseInstant(value: string): Date {
  const date = new Date(value);
  if (typeof value !== "string" ||
      !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(value) ||
      !Number.isFinite(date.getTime()) ||
      new Date(value.slice(0, 10) + "T00:00:00Z").toISOString().slice(0, 10) !== value.slice(0, 10)) {
    throw new Error("Use an ISO timestamp with a UTC offset or Z");
  }
  return date;
}

export function replaySnapshot(snapshot: ObservationSnapshot, options: EvaluationOptions = {}): RecordedReport {
  if (options.now === undefined && !snapshot.collectedAt) {
    throw new Error("Snapshot has no collection time. Supply now or --at.");
  }
  const now = options.now ?? parseInstant(snapshot.collectedAt!);
  if (!(now instanceof Date) || !Number.isFinite(now.getTime())) throw new Error("Invalid evaluation time");
  // Relative dates and observation timestamps must mean the same thing on every host.
  for (const repository of snapshot.repositories) {
    for (const item of Object.values(repository.observations)) {
      if (item.state === "observed" && item.observedAt !== null) parseInstant(item.observedAt);
    }
    for (const key of ["createdAt", "pushedAt"] as const) {
      const item = repository.observations[key];
      if (item.state === "observed") parseInstant(item.value);
    }
  }
  return evaluateSnapshot(snapshot, { ...options, now });
}

export type VerificationResult =
  | { ok: true }
  | { ok: false; reason: "unrecorded" | "engine" | "snapshot" | "policy" | "result" | "invalid" };

export type VerificationPolicies = Pick<EvaluationOptions, "policy" | "projectPolicies">;

export function verifyEvaluation(snapshot: ObservationSnapshot, report: EvaluationReport,
  expected: VerificationPolicies = {}): VerificationResult {
  const record = report?.reproduction;
  if (!record) return { ok: false, reason: "unrecorded" };
  if (record.engineVersion !== buildmarksVersion) return { ok: false, reason: "engine" };
  try {
    if (record.snapshotHash !== digest(snapshot)) return { ok: false, reason: "snapshot" };
    if (record.policyHash !== digest(report.policy) ||
        (expected.policy !== undefined && record.policyHash !== digest(expected.policy)) ||
        record.projectPoliciesHash !== (report.projectPolicies ? digest(report.projectPolicies) : undefined) ||
        (expected.projectPolicies !== undefined && record.projectPoliciesHash !== digest(expected.projectPolicies))) {
      return { ok: false, reason: "policy" };
    }
    const { resultHash, ...settings } = record;
    if (digest({ ...report, reproduction: settings }) !== resultHash) return { ok: false, reason: "result" };
    const replay = replaySnapshot(snapshot, {
      ...(report.projectPolicies ? { projectPolicies: report.projectPolicies } : {}),
      policy: report.policy, now: parseInstant(record.evaluatedAt),
      maxRepositories: record.maxRepositories, includeTrace: record.includeTrace
    });
    return replay.reproduction.resultHash === resultHash ? { ok: true } : { ok: false, reason: "result" };
  } catch {
    return { ok: false, reason: "invalid" };
  }
}
