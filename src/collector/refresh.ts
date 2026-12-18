import { type DetailCache, sections, selection, reusable, deliveryOptions } from "./delivery.js";
import { collectPublicWithPlan, type CollectPublicGitHubProfileOptions, type DetailPlan,
  type FileSummary, type GitHubRepositoryResponse } from "./github-client.js";
import { defaultGitHubCollectorPolicy } from "./policy.js";
import { snapshotFromCollected, type RepositorySnapshot } from "../snapshot/snapshot.js";
import { repositoryObservationKeys, signalDimensions, type RepositoryObservationKey, type ScoreAssessment } from "../shared/types.js";
import { buildmarksVersion } from "../shared/version.js";
import { resolveEvaluationTime } from "../shared/evaluation-time.js";
import type { ProjectPolicySet } from "../evaluation/project-policy.js";
import { compilePolicy, defaultPolicy, type EvaluationPolicy } from "../evaluation/policy.js";
import { digest } from "../evaluation/digest.js";
import { evaluateWithReuse } from "../evaluation/report.js";
import { repositoryHistoryPolicy } from "../shared/evidence-policy.js";
import { dateAtLeastDaysOld, dateWithinDays, type CriterionReuse } from "../scoring/assessment.js";
import { throwIfCancelled } from "../shared/cancellation.js";

interface Entry {
  details?: DetailCache;
  filesKey: string;
  releaseKey: string;
  filesAt: number;
  releasesAt: number;
  summary: FileSummary;
  releases?: DetailPlan["releases"];
  values: Record<RepositoryObservationKey, string>;
  previous: CriterionReuse["previous"];
  outcomes: CriterionReuse["outcomes"];
}

interface CacheData {
  scope: string;
  evaluationScope: string;
  evaluatedAt: number;
  entries: Record<string, Entry>;
  areas?: Record<string, ScoreAssessment>;
}

export interface RefreshOptions extends CollectPublicGitHubProfileOptions {
  username: string;
  evaluationPolicy?: EvaluationPolicy;
  projectPolicies?: ProjectPolicySet;
  /** Opaque JSON from an earlier refresh. Only use trusted local storage. */
  cache?: string;
  forceRefresh?: boolean;
}

function readCache(raw: string | undefined, scope: string, now: number): CacheData | undefined {
  if (!raw) return;
  try {
    const { data, checksum } = JSON.parse(raw) as { data: CacheData; checksum: string };
    if (data.scope !== scope || !Number.isFinite(data.evaluatedAt) || data.evaluatedAt > now ||
        !data.entries || digest(data) !== checksum) return;
    return data;
  } catch {
    return;
  }
}

function keys(repository: GitHubRepositoryResponse) {
  const revision = [repository.owner.login, repository.name, repository.default_branch, repository.pushed_at];
  return {
    filesKey: digest([...revision, repository.homepage]),
    releaseKey: digest([...revision, repository.updated_at])
  };
}

function fresh(time: number, now: number, seconds: number) {
  return time <= now && now - time < seconds * 1000;
}

function observationValues(repo: RepositorySnapshot) {
  const values = {} as Entry["values"];
  for (const key of repositoryObservationKeys) {
    const item = repo.observations[key];
    values[key] = item.state === "observed" ? JSON.stringify(item.value) : item.state;
  }
  return values;
}

function collectionScope(username: string, collector: CollectPublicGitHubProfileOptions) {
  const policy = collector.policy ?? defaultGitHubCollectorPolicy;
  return digest({ collectionFormat: 1, account: username.trim().toLowerCase(),
    authenticated: !!collector.token?.trim(), policy,
    maxTreeEntries: collector.maxTreeEntries, maxResponseBytes: collector.maxResponseBytes });
}

export function planRefresh(options: RefreshOptions) {
  const { username, cache, forceRefresh } = options;
  const policy = options.policy ?? defaultGitHubCollectorPolicy;
  const { level, budget } = deliveryOptions(options.collectionLevel, options.maxDetailRequests);
  const now = resolveEvaluationTime(options.now).getTime();
  const saved = forceRefresh ? undefined : readCache(cache, collectionScope(username, options), now);
  const entries = Object.values(saved?.entries ?? {});
  const count = saved ? entries.length : policy.limits.maxRepositoriesScannedPerProfile;
  const included = selection(options.include) ?? sections.filter(key => level === "deep" ||
    level === "standard" && key !== "activity" && key !== "pulls");
  const size = level === "deep" ? 100 : 20;
  let baseRequests = Math.max(1, Math.ceil(count / 100)) + Number(!!options.token);
  let reused = 0;
  let missing = 0;
  let remaining = budget;
  let requested = 0;
  for (let i = 0; i < count; i++) {
    const entry = entries[i];
    if (!entry || !fresh(entry.filesAt, now, policy.cache.repositoryFileSignalsTtlSeconds)) baseRequests += 3;
    if (!entry?.releases || !fresh(entry.releasesAt, now, policy.cache.profileReportTtlSeconds)) baseRequests += 2;
  }
  const coverage = Array.from({ length: count }, () => 0);
  const costs = [];
  const reserved = new Set<number>();
  for (const key of included) {
    let hits = 0;
    let attempts = 0;
    for (let i = 0; i < count; i++) {
      const entry = entries[i];
      if (key === "changelog" && entry) {
        if (!entry.summary.files.hasChangelog) continue;
        const details = entry.details;
        if (details && !details.releases?.value.tag && reusable(details, "releases", now, size)) continue;
      }
      if (entry?.details && reusable(entry.details, key, now, size)) {
        hits++;
        coverage[i]!++;
        continue;
      }
      const cost = key === "activity" ? 16 : 1;
      if (key === "activity") {
        if (remaining > 0) {
          reserved.add(i);
          remaining--;
          coverage[i]!++;
        } else missing++;
        attempts += cost;
        continue;
      }
      attempts += cost;
      if (remaining > 0) coverage[i]!++;
      else missing++;
      remaining = Math.max(0, remaining - cost);
    }
    requested += attempts;
    reused += hits;
    costs.push({ key, hits, maxRequests: attempts });
    if (key === "pulls" || key === "activity" && !included.includes("pulls")) {
      remaining = Math.max(0, remaining - reserved.size * 15);
    }
  }
  return { level, budget, repositories: count, basis: saved ? "cached sample" : "scan limit",
    baseRequests, baseBudget: policy.limits.maxApiRequestsPerProfile, costs, reusedSections: reused,
    detailRequests: Math.min(requested, budget), maxUncachedRequests: requested, skippedSections: missing,
    repositoriesWithDetail: coverage.filter(value => value > 0).length,
    recommendation: requested <= budget ? level : budget >= 2 * count ? "ci,releases" : budget ? "ci" : "basic" };
}

export async function refreshGitHub(options: RefreshOptions) {
  const { username, cache, forceRefresh, projectPolicies, evaluationPolicy = defaultPolicy, ...collector } = options;
  const policy = collector.policy ?? defaultGitHubCollectorPolicy;
  if (!policy.publicOnly || policy.allowPrivateRepositories || "privateLocal" in options && options.privateLocal) {
    throw new Error("Incremental refresh supports public repositories only");
  }
  compilePolicy(evaluationPolicy);
  const now = resolveEvaluationTime(collector.now);
  const time = now.getTime();
  const scope = collectionScope(username, collector);
  const prior = forceRefresh ? undefined : readCache(cache, scope, time);
  // Project policies only consume completed checks and never affect shared assessment inputs.
  const evaluationScope = digest({ version: buildmarksVersion, evaluationPolicy });
  const next: CacheData = { scope, evaluationScope, evaluatedAt: time, entries: {} };
  const details = new Map<string, DetailCache>();
  const plans = new Map<string, DetailPlan & ReturnType<typeof keys>>();
  const stats = { requests: 0, fileHits: 0, releaseHits: 0, reusedCriteria: 0, totalCriteria: 0, reusedDimensions: 0 };
  const fetcher = collector.fetcher ?? globalThis.fetch?.bind(globalThis);
  if (!fetcher) throw new Error("GitHub refresh requires a fetch implementation");
  const collected = await collectPublicWithPlan(username, {
    ...collector, now, fetcher: (url, init) => {
      stats.requests++;
      return fetcher(url, init);
    }
  }, repository => {
    if (repository.private || repository.owner.login.toLowerCase() !== username.trim().toLowerCase() ||
        !repository.githubId || plans.has(repository.githubId)) {
      throw new Error("Invalid public repository identity for incremental refresh");
    }
    const id = repository.githubId;
    const old = prior?.entries[id];
    const revision = keys(repository);
    const cache = old?.filesKey === revision.filesKey ? old.details ?? {} : {};
    if (old?.releaseKey !== revision.releaseKey) {
      delete cache.releases;
      delete cache.pulls;
      delete cache.activity;
      delete cache.list;
      delete cache.responses;
    }
    details.set(id, cache);
    const files = old && old.filesKey === revision.filesKey &&
      fresh(old.filesAt, time, policy.cache.repositoryFileSignalsTtlSeconds) ? old.summary : undefined;
    const releases = old && old.releaseKey === revision.releaseKey &&
      fresh(old.releasesAt, time, policy.cache.profileReportTtlSeconds) ? old.releases : undefined;
    // Serve free hits first. Spend the remaining budget on missing data before expired data.
    const plan = { ...revision, priority: files && releases ? 0 : !old || !old.releases ? 1 : 2,
      ...(files ? { files } : {}), ...(releases ? { releases } : {}) };
    plans.set(id, plan);
    return plan;
  }, id => details.get(id)!);
  throwIfCancelled(collector.signal);
  const snapshot = snapshotFromCollected(collected);
  const reuse = new Map<string, CriterionReuse>();
  snapshot.repositories.forEach((repo, index) => {
    const raw = collected.repositories[index]!;
    const id = raw.githubId!;
    const plan = plans.get(id)!;
    const old = prior?.entries[id];
    if (raw.files.codebaseShape.treeTruncated) return;
    const filesAt = plan.files ? old!.filesAt : time;
    const releasesAt = plan.releases ? old!.releasesAt : time;
    if (plan.files) stats.fileHits++;
    if (plan.releases) stats.releaseHits++;
    const fileTime = new Date(filesAt).toISOString();
    const releaseTime = new Date(releasesAt).toISOString();
    for (const key of [...repositoryObservationKeys, "tags"] as const) {
      if (key === "createdAt" || key === "pushedAt") continue;
      const observation = repo.observations[key];
      if (observation.state === "observed") {
        observation.observedAt = key === "releases" || key === "tags" ? releaseTime : fileTime;
      }
    }
    const values = observationValues(repo);
    if (old && prior?.evaluationScope === evaluationScope && old.summary.repositoryKind === repo.repositoryKind) {
      const changed = new Set(repositoryObservationKeys.filter(key => old.values[key] !== values[key]));
      const last = new Date(prior!.evaluatedAt);
      const { recentActivityDays, establishedHistoryDays } = repositoryHistoryPolicy;
      if (dateAtLeastDaysOld(raw.createdAt, last, establishedHistoryDays) !==
          dateAtLeastDaysOld(raw.createdAt, now, establishedHistoryDays)) changed.add("createdAt");
      if (dateWithinDays(raw.pushedAt, last, recentActivityDays) !==
          dateWithinDays(raw.pushedAt, now, recentActivityDays)) changed.add("pushedAt");
      reuse.set(repo.id, { previous: old.previous, outcomes: old.outcomes, changed, reused: 0, reusedDimensions: new Set() });
    }
    next.entries[id] = {
      filesKey: plan.filesKey, releaseKey: plan.releaseKey, filesAt, releasesAt,
      summary: { files: raw.files, repositoryKind: raw.repositoryKind!,
        repositoryKindSource: raw.repositoryKindSource!, repositoryKindConfidence: raw.repositoryKindConfidence! },
      ...(typeof raw.releases === "boolean" && typeof raw.tags === "boolean"
        ? { releases: { releases: raw.releases, tags: raw.tags } } : {}),
      values, previous: {}, outcomes: {}
    };
  });
  // All members must match. Never carry a profile aggregate across a removal or failed collection.
  const sameMembers = prior && Object.keys(prior.entries).length === reuse.size &&
    Object.keys(next.entries).length === reuse.size;
  const report = evaluateWithReuse(snapshot, { policy: evaluationPolicy,
    ...(projectPolicies !== undefined ? { projectPolicies } : {}),
    maxRepositories: policy.limits.maxRepositoriesScoredPerProfile }, reuse, sameMembers ? prior.areas : undefined);
  for (const [id, cache] of details) {
    const entry = next.entries[id];
    if (entry && Object.keys(cache).length) entry.details = cache;
  }
  next.areas = report.profile.dimensions;
  for (const repo of report.evaluations) {
    const entry = next.entries[repo.id.slice("github:".length)]!;
    const used = reuse.get(repo.id);
    stats.reusedCriteria += used?.reused ?? 0;
    stats.reusedDimensions += used?.reusedDimensions.size ?? 0;
    for (const key of signalDimensions) {
      const { criteria, ...summary } = repo.dimensions[key]!;
      entry.previous[key] = summary;
      stats.totalCriteria += criteria.length;
      for (const criterion of criteria) entry.outcomes[criterion.criterionId] = criterion.observed;
    }
  }
  return {
    snapshot, report, stats, cache: JSON.stringify({ data: next, checksum: digest(next) }),
    ...(collected.repositoryCollectionFailures ? { repositoryCollectionFailures: collected.repositoryCollectionFailures } : {})
  };
}
