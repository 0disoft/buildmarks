import { buildmarksVersion } from "../shared/version.js";
import { scoringMethodologyVersion } from "../shared/types.js";
import { digest, type RecordedReport } from "./digest.js";
import type { EvaluationReport } from "./report.js";

const supported = new Map([
  ["1.6.0", 6], ["1.7.0", 7], ["1.8.0", 8], ["1.9.0", 9],
  ["1.10.0", 10], ["1.11.0", 11], ["1.12.0", 12], ["1.13.0", 13], ["1.14.0", 14], ["1.15.0", 15], ["1.16.0", 16], ["1.17.0", 17], ["1.18.0", 18], ["1.19.0", 19]
]);

export function replayCompatibility(report: EvaluationReport, engine: string) {
  if (report.version !== 2 || report.schemaVersion !== "buildmarks-report/v2" ||
      report.methodologyVersion !== scoringMethodologyVersion) return "incompatible";
  if (engine === buildmarksVersion) return "current";
  const minor = supported.get(engine);
  if (!minor) return "integrity-only";
  if (report.methodologyVersion !== "3.0.0" || (minor < 11 && report.delivery) ||
      (minor < 12 && report.delivery?.repositories.some(item => item.activity !== undefined)) ||
      (minor < 13 && report.delivery?.repositories.some(item => item.measurements !== undefined))) return "incompatible";
  return minor;
}

// Only project a freshly computed result, never the supplied report.
export function priorResultHash(replay: RecordedReport, engineVersion: string, minor: number) {
  if (minor < 8) delete replay.improvements;
  if (minor < 7) {
    delete replay.profile.assessment.measurement;
    for (const repo of replay.evaluations) {
      delete repo.assessment.measurement;
      if (repo.project) delete repo.project.assessment.measurement;
    }
  }
  const { resultHash, ...settings } = replay.reproduction;
  return digest({ ...replay, reproduction: { ...settings, engineVersion } });
}
