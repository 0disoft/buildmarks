import { deliveryMeasurements } from "./measurement.js";
import { collectActivity, type ActivitySummary } from "./activity.js";
import type { CollectedGitHubRepository } from "../shared/types.js";
import { GitHubCollectorError } from "./github-errors.js";

export type CollectionLevel = "basic" | "standard" | "deep";
export function deliveryOptions(level: unknown = "basic", budget: unknown = 60) {
  if (level !== "basic" && level !== "standard" && level !== "deep") throw new Error("Invalid collection level");
  if (typeof budget !== "number" || !Number.isSafeInteger(budget) || budget < 0) throw new Error("Invalid detail request budget");
  return { level, budget } as const;
}

function records(value: unknown): Record<string, unknown>[] {
  if (!Array.isArray(value) || value.some(item => !item || typeof item !== "object" || Array.isArray(item))) {
    throw new Error("Invalid delivery records");
  }
  return value;
}

function timestamp(value: unknown) {
  if (typeof value !== "string" || !Number.isFinite(Date.parse(value))) throw new Error("Invalid timestamp");
  return Date.parse(value);
}

function runs(value: unknown, branch: string) {
  const items = records((value as { workflow_runs: unknown }).workflow_runs);
  const eligible = items.filter(run => run.event === "push" && run.head_branch === branch &&
    run.status === "completed" && ["success", "failure", "timed_out"].includes(String(run.conclusion)));
  const ordered = eligible.map(run => ({ time: timestamp(run.created_at), success: run.conclusion === "success" }))
    .sort((a, b) => b.time - a.time);
  const successfulRuns = ordered.filter(run => run.success).length;
  return { recentCompletedRuns: ordered.length, successfulRuns, failedRuns: ordered.length - successfulRuns,
    excludedRuns: items.length - ordered.length,
    latestConclusion: !ordered.length ? null : ordered[0]!.success ? "success" : "failure",
    repeatedFailures: ordered.length >= 2 && !ordered[0]!.success && !ordered[1]!.success };
}

function releases(value: unknown, now: number, limit: number) {
  const items = records(value);
  const published = items.filter(item => item.draft !== true).map(item => {
    if (typeof item.prerelease !== "boolean" || typeof item.draft !== "boolean" || !Array.isArray(item.assets) ||
        typeof item.tag_name !== "string") throw new Error("Invalid release");
    const time = timestamp(item.published_at);
    if (time > now) throw new Error("Future release");
    return { time, preview: item.prerelease, tag: item.tag_name,
      notes: typeof item.body === "string" && !!item.body.trim(), assets: item.assets.length > 0 };
  }).sort((a, b) => b.time - a.time);
  const stable = published.filter(item => !item.preview);
  const recent = stable.filter(item => item.time <= now && item.time >= now - 365 * 86400000);
  const latest = stable[0];
  return { tag: latest?.tag, result: { stable: stable.length, stablePublishedAt: recent.map(item => new Date(item.time).toISOString()), prereleases: published.length - stable.length,
    latestStableAt: latest ? new Date(latest.time).toISOString() : null, hasNotes: latest?.notes ?? null,
    hasAssets: latest?.assets ?? null, sampleLimited: items.length >= limit,
    intervalsDays: recent.slice(1).map((item, i) => Math.round((recent[i]!.time - item.time) / 86400000)) } };
}

export interface DeliveryRecord {
  measurements?: ReturnType<typeof deliveryMeasurements>;
  repositoryId: string;
  observedAt: string;
  configured: boolean;
  ci: ReturnType<typeof runs> | null;
  releases: ReturnType<typeof releases>["result"] | null;
  changelogMatch: boolean | null;
  activity?: ActivitySummary | null;
  collaboration?: { closedPulls: number; mergedPulls: number } | null;
  unavailable: string[];
}

export interface DeliveryReport {
  level: "standard" | "deep";
  requests: number;
  budget: number;
  cacheHits: number;
  repositories: DeliveryRecord[];
}

export async function collectDelivery(repo: CollectedGitHubRepository, branch: string, now: Date,
  level: DeliveryReport["level"], json: (path: string) => Promise<unknown>, raw: (path: string) => Promise<string | null>) {
  const base = "/repos/" + encodeURIComponent(repo.owner) + "/" + encodeURIComponent(repo.name);
  const limit = level === "deep" ? 100 : 20;
  const unavailable: string[] = [];
  async function read<T>(key: string, task: () => Promise<T>) {
    try { return await task(); }
    catch (error) {
      const reason = error instanceof GitHubCollectorError ? error.code : "invalid_response";
      unavailable.push(key + ": " + reason);
      return null;
    }
  }
  const ci = await read("ci", async () => runs(await json(base + "/actions/runs?event=push&status=completed&branch=" +
    encodeURIComponent(branch) + "&per_page=" + limit), branch));
  const history = await read("releases", async () => releases(await json(base + "/releases?per_page=" + limit), now.getTime(), limit));
  const result: DeliveryRecord = { repositoryId: "github:" + repo.githubId, observedAt: now.toISOString(),
    configured: repo.files.hasCi, ci, releases: history?.result ?? null, changelogMatch: null, unavailable };
  if (level === "deep") {
    result.collaboration = await read("pulls", async () => {
      const pulls = records(await json(base + "/pulls?state=closed&sort=updated&direction=desc&per_page=100"));
      for (const pull of pulls) if (pull.merged_at !== null) timestamp(pull.merged_at);
      return { closedPulls: pulls.length, mergedPulls: pulls.filter(pull => pull.merged_at !== null).length };
    });
  }
  if (history?.tag && repo.files.hasChangelog) {
    const version = history.tag.replace(/^v(?=[0-9])/, "");
    result.changelogMatch = await read("changelog", async () => {
      const text = await raw(base + "/contents/CHANGELOG.md?ref=" + encodeURIComponent(branch));
      if (!text) throw new Error("Missing changelog");
      return text.split(/[^a-zA-Z0-9.+-]+/).some(word => word === history.tag || word === version);
    });
  }
  if (level === "deep") {
    result.activity = await read("activity", () => collectActivity(repo, base, now.getTime(), json, unavailable));
  }
  result.measurements = deliveryMeasurements(result);
  return result;
}
