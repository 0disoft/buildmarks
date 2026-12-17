import type { DeliveryRecord, Section } from "./delivery.js";

export type MeasurementState = "observed" | "empty" | "partial" | "budget-exhausted" | "rate-limited" | "not-applicable" | "unavailable";
export interface ObservationStatus {
  state: MeasurementState;
  sampleSize: number | null;
  lastSuccessAt: string | null;
  retryable: boolean;
}

export function deliveryMeasurements(record: DeliveryRecord) {
  const { ci, releases, activity, collaboration, unavailable, observedAt } = record;
  function status(key: Section, count: number | null, partial = false, applicable = true): ObservationStatus {
    const error = unavailable.find(reason => reason.startsWith(key + ":"));
    let state: MeasurementState;
    if (!applicable || (record.included && !record.included.includes(key))) state = "not-applicable";
    else if (partial) state = "partial";
    else if (count !== null) state = count === 0 ? "empty" : "observed";
    else if (error?.includes("github_request_budget_exhausted")) state = "budget-exhausted";
    else if (error?.includes("github_rate_limited")) state = "rate-limited";
    else state = "unavailable";
    return { state, sampleSize: count, lastSuccessAt: count === null ? null : record.observedTimes?.[key] ?? observedAt,
      retryable: !["observed", "empty", "not-applicable"].includes(state) };
  }
  return {
    ci: status("ci", ci?.recentCompletedRuns ?? null),
    releases: status("releases", releases ? releases.stable + releases.prereleases : null, releases?.sampleLimited),
    changelog: status("changelog", record.changelogMatch === null ? null : 1, false,
      record.changelogMatch !== null || unavailable.some(item => item.startsWith("changelog:"))),
    collaboration: status("pulls", collaboration?.closedPulls ?? null, false, collaboration !== undefined),
    activity: status("activity", activity?.sampledItems ?? null, !!activity && (activity.sampleLimited ||
      activity.excluded.unknown > 0 || activity.issues.checked < activity.issues.total ||
      activity.pulls.checked < activity.pulls.total), activity !== undefined)
  };
}
