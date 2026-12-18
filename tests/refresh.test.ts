import { planRefresh } from "../src/collector/refresh";
import { analyzeHistory, renderHistoryHtml, updateHistory } from "../src/index";
import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultGitHubCollectorPolicy, defaultPolicy, evaluateSnapshot, renderStaticReportHtml, privateLocalGitHubCollectorPolicy,
  refreshGitHub, verifyEvaluation } from "../src/index";
import { renderGitHubArtifacts } from "../src/cli/render-github-artifacts";

const start = new Date("2026-06-01T00:00:00Z");
const hour = 3600000;
const at = (hours: number) => new Date(start.getTime() + hours * hour);

function github(count = 2) {
  const repos = Array.from({ length: count }, (_, i) => ({
    id: i + 1, name: "repo-" + i, owner: { login: "sample" }, private: false, fork: false, archived: false,
    stargazers_count: 0, forks_count: 0, default_branch: "main", created_at: "2024-01-01T00:00:00Z",
    pushed_at: "2026-05-31T00:00:00Z", updated_at: "2026-05-31T00:00:00Z"
  }));
  const paths: string[] = [];
  const data = { released: false, ci: false, truncated: false, fail: false, missingRelease: false };
  const fetcher = async (url: string) => {
    const path = new URL(url).pathname;
    paths.push(path);
    if (data.fail) return Response.json({}, { status: 401 });
    if (path === "/user") return Response.json({ login: "sample" });
    if (path.endsWith("/repos")) return Response.json(repos);
    if (path.endsWith("/community/profile")) return Response.json({ files: {} });
    if (path.endsWith("/readme")) return new Response("Usage: raw-README-payload");
    if (path.endsWith("/releases")) return data.missingRelease
      ? Response.json({}, { status: 404 }) : Response.json(data.released ? [{ name: "v1" }] : []);
    if (path.endsWith("/tags")) return Response.json([]);
    if (path.includes("/git/trees/")) return Response.json({ truncated: data.truncated,
      tree: ["package.json", "README.md", "src/index.ts", "tests/index.test.ts",
        ...(data.ci ? [".github/workflows/check.yml"] : [])].map(path => ({ path, type: "blob", size: 60 })) });
    throw new Error("Unexpected request");
  };
  return { repos, paths, data, options: { username: "sample", now: start, fetcher } };
}

test("30 unchanged projects skip all 150 detail calls and reproduce the full report", async () => {
  const { options, paths, repos } = github(30);
  const first = await refreshGitHub(options);
  expect(first.stats.requests).toBe(151);
  repos[0]!.stargazers_count++;
  paths.length = 0;
  const warm = await refreshGitHub({ ...options, cache: first.cache, now: at(1) });
  expect(paths).toEqual(["/users/sample/repos"]);
  expect(warm.stats).toMatchObject({ requests: 1, fileHits: 30, releaseHits: 30 });
  expect(warm.stats.reusedCriteria).toBe(warm.stats.totalCriteria);
  expect(warm.stats.reusedDimensions).toBeGreaterThan(0);
  expect(warm.snapshot.repositories[0]!.stars).toBe(1);
  expect(warm.snapshot.repositories[0]!.observations.readme).toMatchObject({ observedAt: start.toISOString() });
  expect(warm.report.profile.limitations.join(" ")).toContain(start.toISOString());
  expect(warm.report).toEqual(evaluateSnapshot(warm.snapshot));
  expect(verifyEvaluation(warm.snapshot, warm.report)).toEqual({ ok: true });
  const same = await refreshGitHub({ ...options, cache: first.cache });
  expect(same.stats.reusedCriteria).toBe(same.stats.totalCriteria);
  expect(same.stats.reusedDimensions).toBe(180);
});

test("independent expiry is inclusive, never extended by hits, and releases can change without pushes", async () => {
  const { options, data, repos } = github(1);
  const cold = await refreshGitHub(options);
  data.released = true;
  const expired = await refreshGitHub({ ...options, cache: cold.cache, now: at(6) });
  expect(expired.stats).toMatchObject({ requests: 3, fileHits: 1, releaseHits: 0 });
  expect(expired.snapshot.repositories[0]!.observations.releases).toMatchObject({ value: true, observedAt: at(6).toISOString() });
  expect(expired.report).toEqual(evaluateSnapshot(expired.snapshot));
  repos[0]!.updated_at = at(7).toISOString();
  const edited = await refreshGitHub({ ...options, cache: expired.cache, now: at(7) });
  expect(edited.stats.requests).toBe(3);
  const later = await refreshGitHub({ ...options, cache: edited.cache, now: at(23) });
  data.ci = true;
  const files = await refreshGitHub({ ...options, cache: later.cache, now: at(24) });
  expect(files.stats).toMatchObject({ requests: 4, fileHits: 0, releaseHits: 1 });
  expect(files.snapshot.repositories[0]!.observations.ci).toMatchObject({ value: true });
  expect(files.report).toEqual(evaluateSnapshot(files.snapshot));
});

test("push, rename and branch changes invalidate details but preserve input order", async () => {
  const { options, repos, data } = github(4);
  const first = await refreshGitHub(options);
  repos[0]!.pushed_at = start.toISOString();
  repos[1]!.name = "renamed";
  repos[2]!.default_branch = "next";
  data.ci = true;
  const mixed = await refreshGitHub({ ...options, cache: first.cache, now: at(1) });
  expect(mixed.stats).toMatchObject({ requests: 16, fileHits: 1, releaseHits: 1 });
  expect(mixed.snapshot.repositories.map(repo => repo.name)).toEqual(repos.map(repo => repo.name));
  expect(mixed.report).toEqual(evaluateSnapshot(mixed.snapshot));
});

test("corruption, forced refresh and clock rollback bypass cached values", async () => {
  const { options } = github(1);
  const { cache } = await refreshGitHub(options);
  for (const override of [{ cache: "{" }, { cache: cache.replace("sha256:", "broken:") },
    { cache, forceRefresh: true }, { cache, now: at(-1) }]) {
    const result = await refreshGitHub({ ...options, ...override });
    expect(result.stats.requests).toBe(6);
    expect(result.stats.reusedCriteria).toBe(0);
  }
});

test("profile policy changes reuse observations but recalculate checks", async () => {
  const { options } = github(2);
  const { cache } = await refreshGitHub(options);
  const policy = { ...defaultPolicy, id: "custom", criteria: defaultPolicy.criteria.slice(1) };
  const changed = await refreshGitHub({ ...options, cache, evaluationPolicy: policy });
  expect(changed.stats).toMatchObject({ requests: 1, fileHits: 2, releaseHits: 2, reusedCriteria: 0 });
  expect(changed.report).toEqual(evaluateSnapshot(changed.snapshot, { policy }));
});

test("project assignments reuse observations and shared criteria across refreshes", async () => {
  const { options } = github(1);
  const initial = await refreshGitHub(options);
  const projectPolicies = { schemaVersion: "buildmarks-project-policies/v1" as const,
    byRepository: { "github:1": "developer-tool" } };
  const changed = await refreshGitHub({ ...options, projectPolicies, cache: initial.cache });
  expect(changed.stats.requests).toBe(1);
  expect(changed.stats.reusedCriteria).toBe(changed.stats.totalCriteria);
  expect(changed.report).toEqual(evaluateSnapshot(changed.snapshot, { projectPolicies }));
  const warm = await refreshGitHub({ ...options, projectPolicies, cache: changed.cache });
  expect(warm.stats.requests).toBe(1);
  expect(warm.report.evaluations[0]!.project!.policyId).toBe("developer-tool");
  expect(verifyEvaluation(warm.snapshot, warm.report, { projectPolicies })).toEqual({ ok: true });
});

test("time thresholds invalidate affected checks even with unchanged observations", async () => {
  const { options, repos } = github(1);
  const day = 24 * hour;
  repos[0]!.pushed_at = new Date(start.getTime() - 180 * day).toISOString();
  repos[0]!.created_at = new Date(start.getTime() - 180 * day + 1).toISOString();
  const cold = await refreshGitHub(options);
  const changed = await refreshGitHub({ ...options, cache: cold.cache, now: new Date(start.getTime() + 1) });
  expect(changed.stats.requests).toBe(1);
  expect(changed.stats.reusedCriteria).toBeLessThan(changed.stats.totalCriteria);
  expect(changed.report).toEqual(evaluateSnapshot(changed.snapshot));
  const checks = changed.report.evaluations[0]!.dimensions.consistency!.criteria;
  expect(checks.find(item => item.criterionId === "consistency.history")?.observed).toBe(true);
  expect(checks.find(item => item.criterionId === "consistency.recent")?.observed).toBe(false);
});

test("membership changes discard missing IDs and recompute profile aggregates", async () => {
  const { options, repos } = github(2);
  const initial = await refreshGitHub(options);
  repos.shift();
  const result = await refreshGitHub({ ...options, cache: initial.cache });
  expect(result.snapshot.repositories).toHaveLength(1);
  expect(result.report).toEqual(evaluateSnapshot(result.snapshot));
  expect(Object.keys(JSON.parse(result.cache).data.entries)).toEqual(["2"]);
});

test("missing release observations retry and incomplete trees never become reusable", async () => {
  const { data, options } = github(1);
  data.missingRelease = true;
  const first = await refreshGitHub(options);
  data.missingRelease = false;
  const second = await refreshGitHub({ ...options, cache: first.cache });
  expect(second.stats.requests).toBe(3);
  expect(second.report).toEqual(evaluateSnapshot(second.snapshot));
  data.truncated = true;
  const truncated = await refreshGitHub(options);
  data.truncated = false;
  const restored = await refreshGitHub({ ...options, cache: truncated.cache });
  expect(restored.stats.requests).toBe(6);
});

test("a tight API budget preserves cache hits and spends remaining requests on missing projects", async () => {
  const { options } = github(2);
  const policy = { ...defaultGitHubCollectorPolicy, limits: { ...defaultGitHubCollectorPolicy.limits,
    maxApiRequestsPerProfile: 6, maxConcurrentRepositoryCollections: 1 } };
  const first = await refreshGitHub({ ...options, policy });
  expect(first.snapshot.repositoryCollectionFailureCount).toBe(1);
  const second = await refreshGitHub({ ...options, policy, cache: first.cache });
  expect(second.stats.requests).toBe(6);
  expect(second.snapshot.repositories).toHaveLength(2);
  expect(second.snapshot.repositoryCollectionFailureCount).toBeUndefined();
});

test("public cache omits credentials and raw bodies, rejects private listings and honors cancellation", async () => {
  const { options, repos, paths } = github(1);
  const result = await refreshGitHub({ ...options, token: "sample-secret" });
  expect(result.cache).not.toContain("sample-secret");
  expect(result.cache).not.toContain("raw-README-payload");
  expect((await refreshGitHub({ ...options, cache: result.cache })).stats.requests).toBe(6);
  paths.length = 0;
  await expect(refreshGitHub({ ...options, policy: privateLocalGitHubCollectorPolicy })).rejects.toThrow();
  await expect(refreshGitHub({ ...options, signal: AbortSignal.abort() })).rejects.toThrow();
  expect(paths).toHaveLength(0);
  repos[0]!.private = true;
  await expect(refreshGitHub({ ...options, cache: result.cache })).rejects.toThrow("public repository identity");
  expect(paths).toEqual(["/users/sample/repos"]);
});

test("artifact refresh recovers corrupt cache and preserves the last complete set on GitHub failure", async () => {
  const root = await mkdtemp(join(tmpdir(), "buildmarks-refresh-"));
  try {
    const { options, data } = github(1);
    const run = () => renderGitHubArtifacts("sample", join(root, "card.svg"), root,
      { ...options, refreshMode: "incremental" });
    expect((await run()).stats?.requests).toBe(6);
    expect((await run()).stats?.requests).toBe(1);
    const cache = join(root, ".buildmarks-cache.json");
    await writeFile(cache, "{");
    expect((await run()).stats?.requests).toBe(6);
    const read = () => Promise.all([cache, join(root, "buildmarks-snapshot.json"), join(root, "buildmarks-report.json"),
      join(root, "buildmarks-report.html"), join(root, "card.svg")].map(path => readFile(path, "utf8")));
    const saved = await read();
    data.fail = true;
    expect(await run()).toMatchObject({ ok: false, preservedExisting: true });
    expect(await read()).toEqual(saved);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("CLI collects only a snapshot, then refreshes reports and optional history in both modes", async () => {
  const { runBuildmarks } = await import("../src/cli/buildmarks");
  const { options } = github(2);
  const root = await mkdtemp(join(tmpdir(), "buildmarks-live-"));
  try {
    const config = join(root, "settings.json");
    const output = join(root, "artifacts");
    await writeFile(config, JSON.stringify({ username: "sample", output: "artifacts", history: true, refresh: "incremental" }));
    const run = (...args: string[]) => runBuildmarks([...args, "--config", config], options.fetcher);
    await run("collect");
    expect(await Bun.file(join(output, "buildmarks-snapshot.json")).exists()).toBe(true);
    expect(await Bun.file(join(output, "buildmarks.svg")).exists()).toBe(false);
    expect(await run("refresh")).toContain("buildmarks-history.html");
    expect(await Bun.file(join(output, ".buildmarks-cache.json")).exists()).toBe(true);
    expect(await run("verify")).toContain("Verified");
    const compact = await run("refresh", "--no-history", "--report-mode", "archive", "--theme", "dark");
    expect(compact).toContain("buildmarks-report-archive.json");
    expect(compact).toContain('"requests":1');
    expect(await run("refresh", "--mode", "full", "--no-history")).not.toContain("history.html");
    expect(await run("verify")).toContain("Verified");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("optional delivery filters runs, separates releases and reuses only recent matching observations", async () => {
  const { data, options } = github(1);
  data.ci = true;
  const run = { event: "push", status: "completed", head_branch: "main", conclusion: "failure", created_at: start.toISOString() };
  const release = { draft: false, prerelease: false, assets: [{}], tag_name: "v2", body: "private body", published_at: start.toISOString() };
  const fetcher = async (url: string) => {
    const { pathname, searchParams } = new URL(url);
    if (pathname.endsWith("/actions/runs")) return Response.json({ workflow_runs: [
      run, run, { ...run, event: "pull_request" }, { ...run, event: "workflow_dispatch" },
      { ...run, head_branch: "dev" }, { ...run, conclusion: "cancelled" },
      { ...run, conclusion: "success", created_at: at(-1).toISOString() }
    ] });
    if (pathname.endsWith("/releases") && searchParams.get("per_page") !== "1") return Response.json([
      release, { ...release, prerelease: true }, { ...release, draft: true }, { ...release, published_at: at(-72).toISOString() }
    ]);
    if (pathname.endsWith("/issues")) return Response.json([]);
    if (pathname.endsWith("/pulls")) return Response.json([{ merged_at: start.toISOString() }, { merged_at: null }]);
    if (pathname.endsWith("/contents/CHANGELOG.md")) return new Response("## v2");
    if (pathname.includes("/git/trees/")) return Response.json({ truncated: false, tree:
      ["package.json", ".github/workflows/test.yml", "CHANGELOG.md", "src/index.ts"].map(path => ({ path, type: "blob", size: 50 })) });
    return options.fetcher(url);
  };
  const basic = await refreshGitHub({ ...options, fetcher });
  expect(basic.report.delivery).toBeUndefined();
  const settings = { ...options, fetcher, collectionLevel: "deep" as const };
  const deep = await refreshGitHub({ ...settings, cache: basic.cache });
  expect(deep.report.delivery!.repositories[0]!.activity!.issues.responseRate).toBeNull();
  expect(deep.report.profile.assessment).toEqual(basic.report.profile.assessment);
  expect(deep.report.delivery).toMatchObject({ requests: 5, cacheHits: 0 });
  expect(deep.report.delivery!.repositories[0]).toMatchObject({
    configured: true, ci: { recentCompletedRuns: 3, successfulRuns: 1, failedRuns: 2, excludedRuns: 4, repeatedFailures: true },
    releases: { stable: 2, prereleases: 1, hasAssets: true, hasNotes: true, intervalsDays: [3] },
    collaboration: { closedPulls: 2, mergedPulls: 1 }, changelogMatch: true, unavailable: []
  });
  expect(renderStaticReportHtml(deep.report)).toContain("Repeated failures");
  expect(deep.report.delivery!.repositories[0]!.measurements!.activity.state).toBe("empty");
  expect(deep.report.delivery!.repositories[0]!.measurements!.ci.state).toBe("observed");
  const invalid = structuredClone(deep.snapshot);
  const delivery = invalid.delivery!;
  const record = delivery.repositories[0]!;
  delete record.measurements;
  expect(() => evaluateSnapshot(invalid)).not.toThrow();
  delivery.repositories.push(record);
  expect(() => evaluateSnapshot(invalid)).toThrow("duplicate");
  delivery.repositories.pop();
  delivery.requests = delivery.budget + 1;
  expect(() => evaluateSnapshot(invalid)).toThrow("budget");
  delivery.requests = 0;
  record.ci!.failedRuns++;
  expect(() => evaluateSnapshot(invalid)).toThrow("CI totals");
  record.ci!.failedRuns--;
  record.releases!.latestStableAt = at(1).toISOString();
  expect(() => evaluateSnapshot(invalid)).toThrow("stable release");
  expect(verifyEvaluation(deep.snapshot, deep.report)).toEqual({ ok: true });
  expect(JSON.stringify(deep)).not.toContain("private body");
  const warm = await refreshGitHub({ ...settings, cache: deep.cache });
  expect(warm.report.delivery).toMatchObject({ requests: 0, cacheHits: 1 });
  const cached = await refreshGitHub({ ...settings, cache: warm.cache, now: new Date(start.getTime() + 60000) });
  expect(cached.snapshot.delivery!.repositories[0]!.observedTimes?.ci).toBe(start.toISOString());
  const repeated = analyzeHistory([deep.snapshot, cached.snapshot]);
  for (const period of repeated.maintenance!) {
    expect(period).toMatchObject({ ciCompared: 0, ciRecovered: null });
  }
  const expired = await refreshGitHub({ ...settings, cache: warm.cache, now: at(1) });
  expect(expired.report.delivery!.requests).toBe(3);

  release.tag_name = "v3";
  const releasesOnly = await refreshGitHub({ ...settings, include: "releases", cache: deep.cache, now: at(7) });
  const check = { ...settings, include: "changelog", cache: releasesOnly.cache, now: at(8) };
  const plan = planRefresh(check);
  expect(plan.costs.find(item => item.key === "changelog")).toEqual({ key: "changelog", hits: 0, maxRequests: 1 });
  const updated = await refreshGitHub(check);
  expect(updated.report.delivery!.requests).toBe(1);
  expect(plan.detailRequests).toBe(updated.report.delivery!.requests);
  expect(planRefresh({ ...check, cache: updated.cache }).detailRequests).toBe(0);
  const fresh = analyzeHistory([deep.snapshot, cached.snapshot, expired.snapshot]);
  for (const period of fresh.maintenance!) {
    expect(period).toMatchObject({ ciCompared: 1, ciRecovered: 0 });
  }
});

test("optional failures and exhausted detail budgets preserve basic reports", async () => {
  const { options } = github(1);
  const fetcher = (url: string) => url.includes("/actions/runs")
    ? Promise.resolve(Response.json({}, { status: 404 })) : options.fetcher(url);
  for (const maxDetailRequests of [0, 1]) {
    const result = await refreshGitHub({ ...options, fetcher, collectionLevel: "standard", maxDetailRequests });
    expect(result.stats.requests).toBe(6 + maxDetailRequests);
    expect(result.report.delivery!.requests).toBe(maxDetailRequests);
    const metrics = result.report.delivery!.repositories[0]!.measurements!;
    expect(metrics.ci.state).toBe(maxDetailRequests ? "unavailable" : "budget-exhausted");
    expect(metrics.releases).toMatchObject({ state: "budget-exhausted", sampleSize: null, retryable: true });
    expect(metrics.activity.state).toBe("not-applicable");
    expect(result.report.delivery!.repositories[0]!.unavailable).toHaveLength(2);
    expect(result.report.evaluations).toHaveLength(1);
    expect(renderStaticReportHtml(result.report)).toContain("Runs unavailable");
  }
});

test("deep public activity measures external responses, filters automation and reports maintenance periods", async () => {
  const { options } = github(1);
  const item = { user: { login: "outside-user" }, author_association: "NONE", state: "open",
    created_at: at(-800).toISOString(), comments: 1 };
  const maintainer = { user: { login: "maintainer-user" }, author_association: "MEMBER" };
  let healthy = false;
  const fetcher = async (url: string) => {
    const { pathname, searchParams } = new URL(url);
    if (pathname.endsWith("/issues")) return Response.json([
      { ...item, number: 1 }, { ...item, number: 2, comments: 0 },
      { ...item, number: 3, state: "closed" }, { ...item, number: 4, pull_request: {}, comments: 0 },
      { ...item, number: 5, user: { login: "dependabot[bot]" } },
      { ...item, number: 6, user: { login: "sample" } },
      { ...item, number: 7, user: null }
    ]);
    if (pathname.endsWith("/comments")) return Response.json([
      { ...maintainer, created_at: at(pathname.includes("/1/") ? -799 : -797).toISOString(), body: "private reply" },
      { ...item, created_at: at(-800).toISOString() }
    ]);
    if (pathname.endsWith("/reviews")) return Response.json([{ ...maintainer, submitted_at: at(-20).toISOString() }]);
    if (pathname.endsWith("/pulls")) return Response.json([]);
    if (pathname.endsWith("/actions/runs")) return Response.json({ workflow_runs: [
      { status: "completed", conclusion: healthy ? "success" : "failure", event: "push", head_branch: "main", created_at: start.toISOString() }
    ] });
    if (pathname.endsWith("/releases") && searchParams.get("per_page") !== "1") return Response.json([
      { draft: false, prerelease: false, tag_name: "v2", assets: [], published_at: start.toISOString() }
    ]);
    return options.fetcher(url);
  };
  const settings = { ...options, fetcher, collectionLevel: "deep" as const };
  const initial = await refreshGitHub(settings);
  const activity = initial.report.delivery!.repositories[0]!.activity!;
  const broken = structuredClone(initial.snapshot);
  const issues = broken.delivery!.repositories[0]!.activity!.issues;
  issues.responded = 8;
  expect(() => evaluateSnapshot(broken)).toThrow("activity responses");
  issues.responded = 2;
  issues.responseRate = 0;
  expect(() => evaluateSnapshot(broken)).toThrow("responseRate");
  expect(activity).toMatchObject({
    excluded: { internal: 1, automation: 1, unknown: 1 },
    issues: { total: 3, checked: 3, responded: 2, open: 2, longUnanswered: 1, medianFirstResponseMinutes: 120 },
    pulls: { total: 1, open: 1, reviewed: 1, responded: 1, externalContributors: 1 }
  });
  expect(JSON.stringify(initial)).not.toMatch(/outside-user|maintainer-user|private reply/);
  expect(renderStaticReportHtml(initial.report)).toContain("Median first response 120 min");
  expect(verifyEvaluation(initial.snapshot, initial.report).ok).toBe(true);
  healthy = true;
  const next = await refreshGitHub({ ...settings, now: at(24) });
  const snapshots = [initial.snapshot, next.snapshot];
  const history = analyzeHistory(snapshots);
  expect(history.maintenance!.map(summary => summary.days)).toEqual([7, 30]);
  expect(history.maintenance![0]).toMatchObject({ ciRecovered: 1, stableReleases: 1, longUnanswered: 1, checkedIssues: 3 });
  expect(renderHistoryHtml(history)).toContain("Last 30 days");
  expect(updateHistory(snapshots, defaultPolicy, updateHistory([initial.snapshot]).cache).report).toEqual(history);
  const limited = await refreshGitHub({ ...settings, maxDetailRequests: 3 });
  const partial = limited.report.delivery!.repositories[0]!.activity!;
  expect(partial.issues).toMatchObject({ checked: 1, responded: 0, responseRate: 0 });
  expect(partial.pulls.responseRate).toBeNull();
  expect(limited.report.delivery!.repositories[0]!.measurements!.activity.state).toBe("partial");
  expect(limited.report.delivery!.requests).toBe(3);
});

test("detail rate limits remain distinct from empty and malformed data", async () => {
  const { options } = github(1);
  const fetcher = (url: string) => url.includes("/actions/runs")
    ? Promise.resolve(Response.json({}, { status: 403, headers: { "x-ratelimit-remaining": "0" } })) : options.fetcher(url);
  const result = await refreshGitHub({ ...options, fetcher, collectionLevel: "standard" });
  const snapshot = result.snapshot;
  const metrics = snapshot.delivery!.repositories[0]!.measurements!;
  expect(metrics.ci).toMatchObject({ state: "rate-limited", retryable: true, lastSuccessAt: null });
  metrics.ci.state = "empty";
  expect(() => evaluateSnapshot(snapshot)).toThrow("measurements");
});

test("balanced deep sampling buys all 30 CI and release samples with 60 attempts", async () => {
  const { options } = github(30);
  const details: string[] = [];
  const fetcher = async (url: string) => {
    const { pathname, searchParams } = new URL(url);
    if (pathname.endsWith("/actions/runs")) {
      details.push("ci");
      return Response.json({ workflow_runs: [] });
    }
    if (searchParams.get("per_page") === "100" && pathname.endsWith("/releases")) {
      details.push("release");
      return Response.json([]);
    }
    return options.fetcher(url);
  };
  const settings = { ...options, fetcher, collectionLevel: "deep" as const, maxDetailRequests: 60 };
  const result = await refreshGitHub(settings);
  expect(details).toEqual([...Array(30).fill("ci"), ...Array(30).fill("release")]);
  expect(result.report.delivery!.repositories.every(row => row.ci && row.releases)).toBe(true);
  expect(result.report.delivery!.requests).toBe(60);
  const next = { ...settings, cache: result.cache, include: "ci,releases" };
  const plan = planRefresh(next);
  expect(plan).toMatchObject({ repositories: 30, detailRequests: 0, reusedSections: 60 });
  const warm = await refreshGitHub(next);
  expect(warm.stats.requests).toBe(1);
  expect(warm.report.delivery!.cacheHits).toBe(30);
  expect(verifyEvaluation(warm.snapshot, warm.report).ok).toBe(true);
});

test("partial detail cache rotates missing projects and preserves separate observation times", async () => {
  const { options } = github(2);
  const calls: string[] = [];
  const fetcher = async (url: string) => {
    const path = new URL(url).pathname;
    if (path.endsWith("/actions/runs")) {
      calls.push(path);
      return Response.json({ workflow_runs: [] });
    }
    return options.fetcher(url);
  };
  const settings = { ...options, fetcher, collectionLevel: "standard" as const, maxDetailRequests: 1 };
  const cold = await refreshGitHub(settings);
  const second = await refreshGitHub({ ...settings, cache: cold.cache, now: at(0.05) });
  expect(calls).toEqual(["/repos/sample/repo-0/actions/runs", "/repos/sample/repo-1/actions/runs"]);
  expect(second.report.delivery!.repositories[0]!.measurements!.ci.lastSuccessAt).toBe(start.toISOString());
  const third = await refreshGitHub({ ...settings, cache: second.cache, now: at(0.1), maxDetailRequests: 2 });
  expect(third.report.delivery!.repositories.every(row => row.ci && row.releases)).toBe(true);
  const fourth = await refreshGitHub({ ...settings, cache: third.cache, now: at(0.2), maxDetailRequests: 2 });
  expect(fourth.report.delivery!.requests).toBe(1);
  expect(fourth.report.delivery!.repositories[0]!.measurements!.releases.lastSuccessAt).toBe(at(0.1).toISOString());
});

test("plan is offline and resume reuses the last published cache", async () => {
  const { runBuildmarks } = await import("../src/cli/buildmarks");
  const root = await mkdtemp(join(tmpdir(), "buildmarks-plan-"));
  try {
    const { options } = github(1);
    const args = ["sample", "--out", root, "--include", "ci", "--budget-mode", "balanced"];
    const fetcher = async (url: string) => url.includes("/actions/runs") ? Response.json({ workflow_runs: [] }) : options.fetcher(url);
    const offline = async () => { throw new Error("no network"); };
    expect(JSON.parse(await runBuildmarks(["plan", ...args], offline)).detailRequests).toBe(30);
    const config = join(root, "config.json");
    await writeFile(config, JSON.stringify({ activityWindowDays: 3650 }));
    args.push("--config", config);
    await runBuildmarks(["refresh", ...args, "--resume"], fetcher);
    expect(JSON.parse(await runBuildmarks(["plan", ...args], offline)).detailRequests).toBe(0);
    expect(await runBuildmarks(["refresh", ...args, "--resume"], fetcher)).toContain('"requests":1');
    await expect(runBuildmarks(["plan", "--include", "xyz"])).rejects.toThrow();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("action refresh retains unchanged cards and publishes current report records", async () => {
  const { runAction } = await import("../src/cli/action");
  const { stat } = await import("node:fs/promises");
  const root = await mkdtemp(join(tmpdir(), "buildmarks-action-"));
  try {
    const { options, data, repos } = github(2);
    for (const repo of repos) repo.pushed_at = new Date(Date.now() - 86400000).toISOString();
    const svg = join(root, "custom.svg");
    const env = { BUILDMARKS_USERNAME: "sample", BUILDMARKS_OUTPUT: svg, BUILDMARKS_REPORT_OUTPUT: root,
      GITHUB_OUTPUT: join(root, "outputs"), GITHUB_STEP_SUMMARY: join(root, "summary") };
    const first = await runAction(env, options.fetcher);
    expect(first.changed).toBe(true);
    const modified = (await stat(svg)).mtimeMs;
    const read = async () => JSON.parse(await readFile(join(root, "buildmarks-report.json"), "utf8"));
    const before = await read();
    const second = await runAction(env, options.fetcher);
    expect(second.changed).toBe(false);
    expect((await stat(svg)).mtimeMs).toBe(modified);
    expect((await read()).snapshotId).not.toBe(before.snapshotId);
    const html = join(root, "buildmarks-report.html");
    await rm(html);
    const restored = await runAction(env, options.fetcher);
    expect(restored).toMatchObject({ changed: true, "report-changed": true, "card-changed": false });
    expect(await readFile(html, "utf8")).toContain("<!doctype html>");
    data.ci = true;
    expect((await runAction(env, options.fetcher))["report-changed"]).toBe(true);
    expect(await readFile(env.GITHUB_OUTPUT, "utf8")).toContain("changed=false");
    expect(await readFile(env.GITHUB_STEP_SUMMARY, "utf8")).toContain("Coverage");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("incremental and forced refresh preserve safe repository failure details and existing output", async () => {
  const root = await mkdtemp(join(tmpdir(), "buildmarks-failures-"));
  try {
    const { options } = github(2);
    const card = join(root, "card.svg");
    await writeFile(card, "previous card");
    const fetcher = (url: string) => url.includes("/repo-0/git/trees/")
      ? Promise.resolve(Response.json({ message: "raw response" }, { status: 404 }))
      : options.fetcher(url);
    for (const refreshMode of ["full", "incremental", "force-refresh"] as const) {
      const result = await renderGitHubArtifacts("sample", card, root, { ...options, fetcher, refreshMode });
      expect(result).toMatchObject({ ok: false, preservedExisting: true });
      expect(result.error).toContain("github_request_failed/tree/status-404=1");
      expect(result.error).not.toContain("raw response");
      expect(await readFile(card, "utf8")).toBe("previous card");
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("report changes follow history links and evidence page transitions", async () => {
  const root = await mkdtemp(join(tmpdir(), "buildmarks-navigation-"));
  try {
    const { options } = github();
    const run = async (historyLink: boolean, splitHtml: boolean) => {
      const result = await renderGitHubArtifacts("sample", join(root, "card.svg"), root,
        { ...options, historyLink, splitHtml });
      expect(result.ok).toBe(true);
      const html = await readFile(join(root, "buildmarks-report.html"), "utf8");
      expect(html.includes('href="buildmarks-history.html"')).toBe(historyLink);
      expect(html.includes('href="buildmarks-evidence.html#check')).toBe(splitHtml);
      return result.reportChanged;
    };
    expect(await run(false, false)).toBe(true);
    expect(await run(false, false)).toBe(false);
    expect(await run(true, false)).toBe(true);
    expect(await run(true, true)).toBe(true);
    expect(await run(true, true)).toBe(false);
    expect(await run(true, false)).toBe(true);
    expect(await run(true, true)).toBe(true);
    expect(await run(false, true)).toBe(true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a smaller release page excludes publications beyond the limit even when drafts were filtered", async () => {
  const { options } = github(1);
  const entries = Array.from({ length: 21 }, (_, i) => ({
    draft: i < 2, prerelease: false, assets: [], tag_name: "v" + (21 - i), published_at: at(-i).toISOString()
  }));
  const fetcher = async (url: string) => {
    const { pathname, searchParams } = new URL(url);
    const size = Number(searchParams.get("per_page"));
    if (pathname.endsWith("/releases") && size > 1) return Response.json(entries.slice(0, size));
    return options.fetcher(url);
  };
  const settings = { ...options, fetcher, include: "releases", collectionLevel: "standard" as const };
  const deep = await refreshGitHub({ ...settings, collectionLevel: "deep" });
  expect(deep.report.delivery!.repositories[0]!.releases?.stable).toBe(19);
  const fresh = await refreshGitHub(settings);
  expect(fresh.report.delivery!.repositories[0]!.releases).toMatchObject({ stable: 18, sampleLimited: true });
  const cached = { ...settings, cache: deep.cache };
  const standard = await refreshGitHub(cached);
  expect(standard.report.delivery!.repositories).toEqual(fresh.report.delivery!.repositories);
  expect(planRefresh(cached).detailRequests).toBe(1);
  expect(standard.report.delivery!.requests).toBe(1);
});

test("refresh plan excludes changelog checks when cached releases have no stable tag", async () => {
  const { options } = github(1);
  const fetcher = async (url: string) => {
    if (new URL(url).pathname.includes("/git/trees/")) {
      return Response.json({ truncated: false, tree: [
        { path: "CHANGELOG.md", type: "blob", size: 100 },
        { path: "src/index.ts", type: "blob", size: 100 }
      ] });
    }
    return options.fetcher(url);
  };
  const settings = { ...options, fetcher, collectionLevel: "standard" as const, include: "changelog" };
  const first = await refreshGitHub(settings);
  const cached = { ...settings, cache: first.cache };
  const warm = await refreshGitHub(cached);
  expect(warm.report.delivery!.requests).toBe(0);
  expect(warm.report.delivery!.repositories[0]!.measurements!.changelog.state).toBe("not-applicable");
  expect(planRefresh(cached)).toMatchObject({ detailRequests: 0, maxUncachedRequests: 0, reusedSections: 1 });
  expect(planRefresh({ ...cached, maxDetailRequests: 0 }).skippedSections).toBe(0);
  expect(planRefresh({ ...cached, now: at(7) }).detailRequests).toBe(2);
});
