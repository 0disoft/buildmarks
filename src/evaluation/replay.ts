import { scoringMethodologyVersion } from "../shared/types.js";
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
  const result = verifyEvaluationDetailed(snapshot, report, expected);
  if (result.status === "verified") return { ok: true };
  return { ok: false, reason: result.status === "mismatch" ? result.reason : "result" };
}

export type DetailedVerificationResult =
  | { status: "verified" | "equivalent" | "integrity-only" | "incompatible" }
  | { status: "mismatch"; reason: "unrecorded" | "snapshot" | "policy" | "result" | "invalid" };

export function verifyEvaluationDetailed(snapshot: ObservationSnapshot, report: EvaluationReport,
  expected: VerificationPolicies = {}): DetailedVerificationResult {
  const record = report?.reproduction;
  if (!record) return { status: "mismatch", reason: "unrecorded" };
  try {
    if (record.snapshotHash !== digest(snapshot)) return { status: "mismatch", reason: "snapshot" };
    if (record.policyHash !== digest(report.policy) ||
        (expected.policy !== undefined && record.policyHash !== digest(expected.policy)) ||
        record.projectPoliciesHash !== (report.projectPolicies ? digest(report.projectPolicies) : undefined) ||
        (expected.projectPolicies !== undefined && record.projectPoliciesHash !== digest(expected.projectPolicies))) {
      return { status: "mismatch", reason: "policy" };
    }
    const { resultHash, ...settings } = record;
    if (digest({ ...report, reproduction: settings }) !== resultHash) return { status: "mismatch", reason: "result" };
    if (report.methodologyVersion !== scoringMethodologyVersion || report.schemaVersion !== "buildmarks-report/v2") {
      return { status: "incompatible" };
    }
    const sameEngine = record.engineVersion === buildmarksVersion;
    if (!sameEngine && !["1.6.0", "1.7.0", "1.8.0", "1.9.0", "1.10.0", "1.11.0"].includes(record.engineVersion)) return { status: "integrity-only" };
    const replay = replaySnapshot(snapshot, {
      ...(report.projectPolicies ? { projectPolicies: report.projectPolicies } : {}),
      policy: report.policy, now: parseInstant(record.evaluatedAt),
      maxRepositories: record.maxRepositories, includeTrace: record.includeTrace
    });
    if (sameEngine) {
      return replay.reproduction.resultHash === resultHash
        ? { status: "verified" } : { status: "mismatch", reason: "result" };
    }
    // Only project the fresh replay to the previous envelope.
    if (["1.6.0", "1.7.0"].includes(record.engineVersion)) delete replay.improvements;
    if (record.engineVersion === "1.6.0") {
      delete replay.profile.assessment.measurement;
      for (const repo of replay.evaluations) {
        delete repo.assessment.measurement;
        if (repo.project) delete repo.project.assessment.measurement;
      }
    }
    const { resultHash: currentHash, ...current } = replay.reproduction;
    const prior = { ...replay, reproduction: { ...current, engineVersion: record.engineVersion } };
    return digest(prior) === resultHash ? { status: "equivalent" } : { status: "mismatch", reason: "result" };
  } catch {
    return { status: "mismatch", reason: "invalid" };
  }
}
