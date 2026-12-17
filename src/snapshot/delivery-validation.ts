import type { ActivitySummary } from "../collector/activity.js";
import { sections, type DeliveryReport } from "../collector/delivery.js";
import { deliveryMeasurements } from "../collector/measurement.js";
import { digest } from "../evaluation/digest.js";
import type { ObservationSnapshot } from "./snapshot.js";

function check(condition: unknown, field: string): asserts condition {
  if (!condition) throw new Error("Invalid delivery data: " + field);
}

function counts(...values: number[]) {
  return values.every(value => Number.isSafeInteger(value) && value >= 0);
}

function instant(text: string, field: string) {
  const time = Date.parse(text);
  check(typeof text === "string" && Number.isFinite(time) && new Date(time).toISOString() === text, field);
  return time;
}

export function validateActivitySummary(activity: ActivitySummary) {
  const { issues, pulls, excluded, sampledItems } = activity;
  check(issues && pulls && excluded && activity.windowDays === 90 && counts(sampledItems, excluded.automation,
    excluded.internal, excluded.unknown) && sampledItems <= 100 && activity.sampleLimited === (sampledItems === 100),
    "activity sample");
  for (const group of [issues, pulls]) {
    check(counts(group.total, group.open, group.responded, group.checked) && group.open <= group.total &&
      group.checked <= Math.min(5, group.total) && group.responded <= group.checked, "activity responses");
    check(group.responseRate === (group.checked ? group.responded / group.checked : null), "activity responseRate");
  }
  check(issues.total + pulls.total + excluded.automation + excluded.internal + excluded.unknown === sampledItems,
    "activity totals");
  check(counts(issues.longUnanswered) && issues.longUnanswered <= Math.min(issues.open, issues.checked - issues.responded),
    "longUnanswered");
  const median = issues.medianFirstResponseMinutes;
  check(issues.responded ? median !== null && counts(median) : median === null, "medianFirstResponseMinutes");
  check(counts(pulls.reviewed, pulls.externalContributors) && pulls.reviewed <= pulls.responded &&
    pulls.externalContributors <= pulls.total && (pulls.total === 0 || pulls.externalContributors > 0) &&
    typeof pulls.contributionGuide === "boolean", "pull requests");
}

export function validateDeliveryReport(report: DeliveryReport, snapshot: ObservationSnapshot) {
  check(report && (report.level === "standard" || report.level === "deep") && Array.isArray(report.repositories),
    "collection level or repositories");
  check(counts(report.budget, report.requests, report.cacheHits) && report.requests <= report.budget &&
    report.cacheHits <= report.repositories.length, "request budget");
  check(snapshot.collectedAt && snapshot.signalVisibility?.reportVisibility !== "private-local", "public collection time");
  const collectedAt = Date.parse(snapshot.collectedAt);
  const remaining = new Set(snapshot.repositories.filter(repo => repo.id.startsWith("github:")).map(repo => repo.id));
  const limit = report.level === "deep" ? 100 : 20;
  for (const item of report.repositories) {
    check(item && remaining.delete(item.repositoryId), "duplicate or unknown repositoryId");
    const observed = instant(item.observedAt, "observedAt");
    check(observed <= collectedAt && typeof item.configured === "boolean" && Array.isArray(item.unavailable) &&
      item.unavailable.every(reason => typeof reason === "string") &&
      (item.changelogMatch === null || typeof item.changelogMatch === "boolean"), "observation metadata");
    if (item.included !== undefined) {
      check(Array.isArray(item.included) && item.included.length > 0 && new Set(item.included).size === item.included.length &&
        item.included.every(key => sections.includes(key)), "included");
    }
    if (item.observedTimes !== undefined) {
      check(item.observedTimes && typeof item.observedTimes === "object" && !Array.isArray(item.observedTimes) &&
        Object.keys(item.observedTimes).every(key => sections.some(section => section === key)), "observedTimes");
      for (const date of Object.values(item.observedTimes)) check(instant(date, "observedTimes") <= observed, "future observation");
    }
    const { ci, releases, collaboration, activity } = item;
    const releaseTime = item.observedTimes?.releases ? Date.parse(item.observedTimes.releases) : observed;
    if (ci !== null) {
      check(ci && counts(ci.successfulRuns, ci.failedRuns, ci.recentCompletedRuns, ci.excludedRuns) &&
        ci.successfulRuns + ci.failedRuns === ci.recentCompletedRuns && ci.recentCompletedRuns + ci.excludedRuns <= limit,
        "CI totals");
      check((ci.latestConclusion === null && ci.recentCompletedRuns === 0 ||
        ci.latestConclusion === "success" && ci.successfulRuns > 0 ||
        ci.latestConclusion === "failure" && ci.failedRuns > 0) && typeof ci.repeatedFailures === "boolean" &&
        (!ci.repeatedFailures || ci.failedRuns >= 2 && ci.latestConclusion === "failure"), "CI conclusion");
    }
    if (releases !== null) {
      check(releases && counts(releases.stable, releases.prereleases) && releases.stable + releases.prereleases <= limit &&
        typeof releases.sampleLimited === "boolean" && Array.isArray(releases.intervalsDays) &&
        releases.intervalsDays.every(value => counts(value) && value <= 365) &&
        releases.intervalsDays.length <= Math.max(0, releases.stable - 1), "release sample");
      const latest = releases.latestStableAt === null ? null : instant(releases.latestStableAt, "latestStableAt");
      check(releases.stable ? latest !== null && latest <= releaseTime && typeof releases.hasAssets === "boolean" &&
        typeof releases.hasNotes === "boolean" : latest === null && releases.hasAssets === null && releases.hasNotes === null,
        "stable release");
      if (releases.stablePublishedAt !== undefined) {
        const dates = releases.stablePublishedAt;
        check(Array.isArray(dates) && dates.length <= releases.stable &&
          releases.intervalsDays.length === Math.max(0, dates.length - 1), "stablePublishedAt");
        const times = dates.map(date => instant(date, "stablePublishedAt"));
        const cutoff = releaseTime - 365 * 86400000;
        check((times[0] ?? null) === (latest !== null && latest >= cutoff ? latest : null) &&
          times.every((time, i) => time >= cutoff && (!i || time <= times[i - 1]! &&
            Math.round((times[i - 1]! - time) / 86400000) === releases.intervalsDays[i - 1])), "release chronology");
      }
    }
    check(report.level === "deep" || (activity === undefined && collaboration === undefined), "deep-only data");
    if (collaboration != null) check(counts(collaboration.closedPulls, collaboration.mergedPulls) &&
      collaboration.mergedPulls <= collaboration.closedPulls && collaboration.closedPulls <= 100, "merged pulls");
    if (activity != null) validateActivitySummary(activity);
    if (item.measurements !== undefined) check(digest(item.measurements) === digest(deliveryMeasurements(item)), "measurements");
  }
}
