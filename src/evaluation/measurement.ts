import type { MeasurementScope, ScoreAssessment } from "../shared/types.js";

// Only applicable areas participate in the denominator, just as in scoring.
export function measured(assessment: ScoreAssessment,
  areas: readonly { id: string; weight: number; assessment: ScoreAssessment }[],
  provisional = false): ScoreAssessment {
  let total = 0;
  let observed = 0;
  const missingDimensions: string[] = [];
  for (const area of areas) {
    if (area.assessment.applicability === "not-applicable" || area.weight <= 0) continue;
    total += area.weight;
    if (area.assessment.score === null) missingDimensions.push(area.id);
    else observed += area.weight;
  }
  const observedWeight = total ? observed / total : 0;
  const resultStatus = assessment.score === null ? "unavailable"
    : provisional || missingDimensions.length || assessment.coverage.observed < assessment.coverage.expected
      ? "provisional" : "confirmed";
  return { ...assessment, measurement: {
    observedWeight, excludedWeight: total ? (total - observed) / total : 0, missingDimensions, resultStatus
  } };
}

export function weightLabel(scope: MeasurementScope): string {
  if (scope.resultStatus === "unavailable") return "Not scored";
  const percent = Math.min(scope.missingDimensions.length ? 99 : 100, Math.round(scope.observedWeight * 100));
  return (scope.resultStatus === "provisional" ? "Provisional · " : "") + percent + "% weight observed";
}
