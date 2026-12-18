import { deliveryMeasurements } from "./measurement.js";
import { activityList, type ResponseCache, collectActivity, type ActivitySummary } from "./activity.js";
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
  return { pageCount: items.length, tag: latest?.tag, result: { stable: stable.length, stablePublishedAt: recent.map(item => new Date(item.time).toISOString()), prereleases: published.length - stable.length,
    latestStableAt: latest ? new Date(latest.time).toISOString() : null, hasNotes: latest?.notes ?? null,
    hasAssets: latest?.assets ?? null, sampleLimited: items.length >= limit,
    intervalsDays: recent.slice(1).map((item, i) => Math.round((recent[i]!.time - item.time) / 86400000)) } };
}

export interface DeliveryRecord {
  measurements?: ReturnType<typeof deliveryMeasurements>;
  included?: Section[];
  observedTimes?: Partial<Record<Section, string>>;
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

export const sections = ["ci", "releases", "activity", "pulls", "changelog"] as const;
export type Section = typeof sections[number];
export function selection(include?: string) {
  if (include === undefined) return undefined;
  const keys = include.split(",").map(key => key.trim());
  if (!keys.length || keys.some(key => !sections.includes(key as Section)) || new Set(keys).size !== keys.length)
    throw new Error("Expected distinct sections: " + sections.join(","));
  if (keys.includes("changelog") && !keys.includes("releases")) keys.push("releases");
  return sections.filter(key => keys.includes(key));
}

export interface DetailCache {
  ci?: { at: number; size: number; value: DeliveryRecord["ci"] };
  releases?: { at: number; size: number; value: ReturnType<typeof releases> };
  pulls?: { at: number; value: NonNullable<DeliveryRecord["collaboration"]> };
  changelog?: { at: number; tag: string; value: boolean };
  list?: { at: number; items: Awaited<ReturnType<typeof activityList>> };
  responses?: ResponseCache;
  activity?: { at: number; value: ActivitySummary };
}

export function reusable(cache: DetailCache, key: Section, now: number, size: number) {
  const item = cache[key];
  if (!item || item.at > now) return false;
  if (key === "changelog" && cache.changelog?.tag !== cache.releases?.value.tag) return false;
  if ("size" in item && item.size !== size) {
    if (key === "ci" && cache.ci?.value) {
      const sample = cache.ci.value.recentCompletedRuns + cache.ci.value.excludedRuns;
      if (sample >= Math.min(item.size, size)) return false;
    } else if (key === "releases" && cache.releases) {
      const { pageCount, result } = cache.releases.value;
      if (result.sampleLimited || pageCount === undefined || pageCount >= size) return false;
    } else return false;
  }
  const ttl = { ci: 600, releases: 21600, activity: 1800, pulls: 1800, changelog: Infinity };
  return now - item.at < ttl[key] * 1000;
}

export async function collectDelivery(repos: CollectedGitHubRepository[], branches: Map<string | undefined, string>,
  now: Date, level: DeliveryReport["level"], json: (path: string) => Promise<unknown>,
  raw: (path: string) => Promise<string | null>, cacheFor: (id: string) => DetailCache,
  include?: string, signal?: AbortSignal) {
  const time = now.getTime();
  const size = level === "deep" ? 100 : 20;
  const selected = selection(include) ?? sections.filter(key => level === "deep" || !["activity", "pulls"].includes(key));
  const jobs = repos.filter(repo => repo.githubId && repo.visibility !== "private").map(repo => {
    const id = repo.githubId!;
    const record: DeliveryRecord = { repositoryId: "github:" + id, observedAt: now.toISOString(),
      configured: repo.files.hasCi, ci: null, releases: null, changelogMatch: null, unavailable: [], observedTimes: {} };
    if (include) record.included = selected;
    return { repo, record, cache: cacheFor(id), branch: branches.get(id)!, hits: 0, attempts: 0,
      base: "/repos/" + encodeURIComponent(repo.owner) + "/" + encodeURIComponent(repo.name) };
  });
  for (const key of ["ci", "releases", "list", "pulls", "activity", "changelog"] as const) {
    if (key === "list") {
      if (!selected.includes("activity")) continue;
      for (const { cache, record, base } of [...jobs].sort((a,b) => (a.cache.list?.at ?? 0) - (b.cache.list?.at ?? 0))) {
        signal?.throwIfAborted();
        if (cache.list && time - cache.list.at < 1800000) continue;
        delete cache.list;
        delete cache.activity;
        try {
          cache.list = { at: time, items: await activityList(base, time, json) };
        } catch (error) {
          signal?.throwIfAborted();
          record.activity = null;
          record.unavailable.push("activity: " + (error instanceof GitHubCollectorError ? error.code : "invalid_response"));
        }
      }
      continue;
    }
    if (!selected.includes(key)) continue;
    const ordered = [...jobs].sort((a,b) => (a.cache[key]?.at ?? 0) - (b.cache[key]?.at ?? 0));
    for (const job of ordered) {
      signal?.throwIfAborted();
      const { record, cache, base, branch, repo } = job;
      if (key === "activity" && !cache.list) { job.attempts++; continue; }
      const tag = cache.releases?.value.tag;
      if (key === "changelog" && (!record.releases || !tag || !repo.files.hasChangelog)) continue;
      const hit = reusable(cache, key, time, size);
      job.attempts++;
      if (hit) job.hits++;
      try {
        if (key === "ci") {
          if (!hit) cache.ci = { at: time, size, value: runs(await json(base + "/actions/runs?event=push&status=completed&branch=" +
            encodeURIComponent(branch) + "&per_page=" + size), branch) };
          record.ci = cache.ci!.value;
        } else if (key === "releases") {
          if (!hit) cache.releases = { at: time, size, value: releases(await json(base + "/releases?per_page=" + size), time, size) };
          record.releases = cache.releases!.value.result;
        } else if (key === "pulls") {
          if (!hit) {
            const pulls = records(await json(base + "/pulls?state=closed&sort=updated&direction=desc&per_page=100"));
            for (const pull of pulls) if (pull.merged_at !== null) timestamp(pull.merged_at);
            cache.pulls = { at: time, value: { closedPulls: pulls.length, mergedPulls: pulls.filter(p => p.merged_at !== null).length } };
          }
          record.collaboration = cache.pulls!.value;
        } else if (key === "changelog" && tag) {
          if (!hit) {
            const text = await raw(base + "/contents/CHANGELOG.md?ref=" + encodeURIComponent(branch));
            if (!text) throw new Error("Missing changelog");
            const version = tag.replace(/^v(?=[0-9])/, "");
            cache.changelog = { at: time, tag, value: text.split(/[^a-zA-Z0-9.+-]+/).some(word => word === tag || word === version) };
          }
          record.changelogMatch = cache.changelog!.value;
        } else if (key === "activity") {
          const failures = record.unavailable.length;
          const responses = cache.responses ??= {};
          for (const [id, value] of Object.entries(responses)) if (time - value.at >= 3600000) delete responses[id];
          record.activity = hit ? cache.activity!.value :
            await collectActivity(repo, base, time, json, record.unavailable, cache.list!.items, responses, signal);
          if (!hit && failures === record.unavailable.length) cache.activity = { at: cache.list!.at, value: record.activity };
        }
        record.observedTimes![key] = new Date(key === "activity" ? cache.list!.at : hit ? cache[key]!.at : time).toISOString();
      } catch (error) {
        signal?.throwIfAborted();
        if (key === "pulls") record.collaboration = null;
        if (key === "activity") record.activity = null;
        record.unavailable.push(key + ": " + (error instanceof GitHubCollectorError ? error.code : "invalid_response"));
      }
    }
  }
  for (const { record } of jobs) record.measurements = deliveryMeasurements(record);
  return { repositories: jobs.map(job => job.record), cacheHits: jobs.filter(job => job.hits === job.attempts && job.hits).length };
}
