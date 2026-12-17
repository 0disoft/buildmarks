import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { analyzeHistory, updateHistory, defaultPolicy, importLegacyProfile, renderHistoryCard, renderHistoryHtml } from "../src/index";
import { privateLocalSignalVisibility } from "../src/legacy";
import { runBuildmarks } from "../src/cli/buildmarks";
import { runOffline } from "../src/cli/offline";

const fixture = JSON.parse(readFileSync("fixtures/example-public-profile.json", "utf8"));
const base = { ...fixture.repositories[0], repositoryKind: "library" };
function snapshot(day: number, repos = [base]) {
  return importLegacyProfile({ username: "example", generatedAt: new Date(Date.UTC(2026, 4, day)).toISOString(),
    repositories: repos });
}

test("compares all matching IDs, separates membership and matches a renamed project", () => {
  const before = snapshot(1, [{ ...base, hasCi: false }, { ...base, name: "unseen" }]);
  const after = snapshot(2, [{ ...base, name: "renamed", hasLicense: false }, { ...base, name: "new" }]);
  before.repositories[0]!.id = after.repositories[0]!.id = "github:15";
  after.repositoryCollectionFailureCount = 1;
  const report = analyzeHistory([after, before]);
  const interval = report.intervals[0]!;
  expect(report.points[0]!.snapshotId).toBe(before.snapshotId);
  expect(report.points[1]!.selection.missedCount).toBe(1);
  expect(interval.comparableCount).toBe(1);
  expect(interval.projects[0]).toMatchObject({ renamed: true, id: "github:15" });
  expect(interval.newlyObserved[0]!.name).toBe("new");
  expect(interval.noLongerObserved[0]!.name).toBe("unseen");
  expect(interval.resolved).toBeGreaterThan(0);
  expect(interval.regressed).toBeGreaterThan(0);
  expect(interval.overall).toEqual(analyzeHistory([snapshot(1, [{ ...base, hasCi: false }]),
    snapshot(2, [{ ...base, hasLicense: false }])]).intervals[0]!.overall);
});

test("time alone changes history checks without generating regressions", () => {
  const report = analyzeHistory([snapshot(1), snapshot(2), snapshot(260)]);
  expect(report.intervals).toHaveLength(2);
  const interval = report.intervals[1]!;
  expect(interval.timeChanges).toBeGreaterThan(0);
  expect(interval.overall.delta).toBe(0);
  expect(interval.regressed).toBe(0);
  expect(interval.projects[0]!.checks).toEqual([]);
});

test("renewing a recent push keeps a passing check without reporting a new improvement", () => {
  const before = snapshot(1);
  const later = snapshot(260, [{ ...base, pushedAt: "2027-01-01T00:00:00Z" }]);
  const interval = analyzeHistory([before, later]).intervals[0]!;
  expect(interval.projects[0]!.checks).toContainEqual(expect.objectContaining({
    criterionId: "maintainability.recent", kind: "maintained"
  }));
  expect(interval.resolved).toBe(0);
});

test("lost evidence, changed kinds, incomplete trees and empty cohorts never create numeric deltas", () => {
  const before = snapshot(1);
  const missing = snapshot(2, [{ ...base, unavailableObservations: ["ci"] }]);
  const interval = analyzeHistory([before, missing]).intervals[0]!;
  expect(interval.projects[0]!.checks.some(item => item.kind === "coverage")).toBe(true);
  expect(interval.regressed).toBe(0);
  expect(interval.overall.delta).toBeNull();
  const changed = snapshot(2, [{ ...base, repositoryKind: "documentation" }]);
  expect(analyzeHistory([before, changed]).intervals[0]!.comparableCount).toBe(0);
  const partial = snapshot(2, [{ ...base, codebaseShape: { ...base.codebaseShape, treeTruncated: true } }]);
  const result = analyzeHistory([before, partial]);
  expect(result.points[1]!.selection.missedCount).toBe(1);
  expect(result.intervals[0]!.projects).toEqual([]);
  expect(result.intervals[0]!.overall.delta).toBeNull();
  expect(renderHistoryCard(result)).toContain("No comparable scores");
});

test("one policy is applied to all dates, including measured zero scores", () => {
  const policy = { ...defaultPolicy, id: "only-tests", criteria: ["maintainability.tests"] };
  const before = snapshot(1, [{ ...base, hasTests: false }]);
  const after = snapshot(2);
  const interval = analyzeHistory([before, after], policy).intervals[0]!;
  expect(interval.overall.before).toBe(0);
  expect(interval.overall.delta).toBeGreaterThan(0);
  expect(interval.resolved).toBe(1);
  expect(interval.dimensions.find(item => item.id === "shipping")!.delta).toBeNull();
});

test("rejects conflicting accounts, times, local identities and snapshot IDs", () => {
  const before = snapshot(1);
  expect(() => analyzeHistory([])).toThrow();
  expect(() => analyzeHistory([before, before])).toThrow("Duplicate");
  expect(() => analyzeHistory([before, snapshot(1)])).toThrow("times");
  expect(() => analyzeHistory([{ ...before, collectedAt: null }])).toThrow("dated");
  expect(() => analyzeHistory([before, { ...snapshot(2), username: "other" }])).toThrow("account");
  const bad = snapshot(2);
  bad.repositories[0]!.name = "different";
  expect(() => analyzeHistory([before, bad])).toThrow("owner");
});

test("private projects are never joined or named and mixed scopes are rejected", () => {
  const local = (day: number) => importLegacyProfile({ username: "example", generatedAt: snapshot(day).collectedAt,
    signalVisibility: privateLocalSignalVisibility, repositories: [{ ...base, owner: "secret-owner", url: undefined,
      name: "Private repository 1", visibility: "private", redactedName: true }] });
  const before = local(1);
  const after = local(2);
  after.repositories[0]!.id = before.repositories[0]!.id;
  const report = analyzeHistory([before, after]);
  expect(report.intervals[0]!.projects).toEqual([]);
  expect(report.points[0]!.privateCount).toBe(1);
  expect(JSON.stringify(report)).not.toContain("secret-owner");
  expect(renderHistoryHtml(report)).toContain("Private-local files");
  expect(renderHistoryCard(report)).toContain("Private-local");
  expect(() => analyzeHistory([snapshot(1), after])).toThrow("visibility");
});

test("history CLI appends, reuses identical input, rejects conflicts and preserves published files", async () => {
  const root = await mkdtemp(join(tmpdir(), "buildmarks-history-"));
  try {
    const input = join(root, "latest.json");
    const store = join(root, "history");
    const run = () => runOffline(["history", input, "--store", store, "--out", root]);
    const output = join(root, "buildmarks-history.json");
    const first = snapshot(1);
    await writeFile(input, JSON.stringify(first));
    await run();
    expect(JSON.parse(await readFile(output, "utf8")).intervals).toEqual([]);
    const second = snapshot(2);
    await writeFile(input, JSON.stringify(second));
    await run();
    const saved = await readFile(output, "utf8");
    expect(JSON.parse(saved).points).toHaveLength(2);
    await run();
    await writeFile(input, JSON.stringify(snapshot(2)));
    await expect(run()).rejects.toThrow("already exists");
    await writeFile(input, JSON.stringify(first));
    await expect(run()).rejects.toThrow("append-only");
    const files = (await readdir(store, { recursive: true })).filter(path => path.endsWith(".snapshot.json"));
    expect(files).toHaveLength(2);
    await writeFile(join(store, files[0]!), "{");
    await expect(run()).rejects.toThrow("Invalid history");
    expect(await readFile(output, "utf8")).toBe(saved);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("history reuses identical intervals and invalidates both neighbors of an edited point", () => {
  const days = Array.from({ length: 6 }, (_, i) => snapshot(i + 1));
  const cold = updateHistory(days.slice(0, 5));
  expect(cold.stats.evaluations).toBe(9);
  const warm = updateHistory(days, defaultPolicy, cold.cache);
  expect(warm.stats).toEqual({ evaluations: 2, reusedIntervals: 4 });
  expect(warm.report).toEqual(analyzeHistory(days));
  expect(updateHistory(days, defaultPolicy, warm.cache).stats.evaluations).toBe(0);
  days[2] = snapshot(3, [{ ...base, hasCi: false }]);
  const edited = updateHistory(days, defaultPolicy, warm.cache);
  expect(edited.stats.reusedIntervals).toBe(3);
  expect(edited.report).toEqual(analyzeHistory(days));
  for (const bad of ["{", warm.cache.replace("sha256:", "corrupt:")]) {
    expect(updateHistory(days, defaultPolicy, bad).stats.evaluations).toBe(11);
  }
  const policy = { ...defaultPolicy, id: "changed" };
  const changed = updateHistory(days, policy, warm.cache);
  expect(changed.stats.reusedIntervals).toBe(0);
  expect(changed.report).toEqual(analyzeHistory(days, policy));
});

test("indexed history reads an inclusive window, verifies older files and rebuilds damaged indexes", async () => {
  const root = await mkdtemp(join(tmpdir(), "buildmarks-window-"));
  try {
    const store = join(root, "archive");
    const input = join(root, "latest.json");
    const run = (...args: string[]) => runBuildmarks(["history", input, "--store", store, "--out", root, ...args]);
    const points = [snapshot(1), snapshot(10), snapshot(11)];
    for (const item of points) {
      await writeFile(input, JSON.stringify(item));
      await run();
    }
    const files = await readdir(store, { recursive: true });
    const index = join(store, files.find(path => path.endsWith(".history-index.json"))!);
    const oldest = join(store, files.find(path => path.endsWith(Date.parse(points[0]!.collectedAt!) + ".snapshot.json"))!);
    const output = join(root, "buildmarks-history.json");
    await writeFile(oldest, "{");
    await run("--since", "1d");
    const saved = await readFile(output, "utf8");
    expect(JSON.parse(saved)).toEqual(JSON.parse(JSON.stringify(analyzeHistory(points.slice(1)))));
    await expect(run("--since", "1d", "--verify-store")).rejects.toThrow("Invalid history");
    await writeFile(oldest, JSON.stringify(snapshot(1)));
    await expect(run("--verify-store")).rejects.toThrow("hash mismatch");
    expect(await readFile(output, "utf8")).toBe(saved);
    await writeFile(oldest, JSON.stringify(points[0]));
    await writeFile(index, "{");
    await run("--since", "1d");
    expect(JSON.parse(await readFile(index, "utf8")).data.entries).toHaveLength(3);
    await run("--verify-store");
    expect(JSON.parse(await readFile(output, "utf8")).points).toHaveLength(3);
    await expect(run("--since", "0d")).rejects.toThrow("positive duration");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("maintenance separates the latest sample from adjacent windows and rejects unsupported cards", async () => {
  const first = snapshot(1);
  const middle = snapshot(8, [{ ...base, hasCi: false }]);
  const last = snapshot(15, [base, { ...base, name: "added" }]);
  const report = analyzeHistory([first, middle, last]);
  const week = report.maintenance![0]!;
  expect(week.from).toBe(middle.collectedAt!);
  expect(week.prior).toMatchObject({ from: first.collectedAt, to: middle.collectedAt, intervals: 1 });
  expect(week.newlyObserved).toBe(1);
  expect(week.resolved).toBeGreaterThan(0);
  expect(renderHistoryHtml(report).match(/Open unanswered/g)).toHaveLength(1);
  expect(renderHistoryHtml(report)).toContain("Previous window");
  expect(() => renderHistoryCard(analyzeHistory([last]), { maintenanceDays: 7 })).toThrow("interval");
  const root = await mkdtemp(join(tmpdir(), "buildmarks-maintenance-"));
  try {
    const input = join(root, "latest.json");
    const previous = join(root, "previous.json");
    await writeFile(input, JSON.stringify(last));
    await writeFile(previous, JSON.stringify(middle));
    await runBuildmarks(["history", input, "--previous", previous, "--out", root, "--maintenance-card", "7d"]);
    expect(await readFile(join(root, "buildmarks-history.svg"), "utf8")).toContain("Last 7 days");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
