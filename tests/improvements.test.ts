import { test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { importLegacyProfile, replaySnapshot, renderStaticReportHtml, simulateImprovements } from "../src/index";
import { runBuildmarks } from "../src/cli/buildmarks";

const fixture = JSON.parse(readFileSync("fixtures/example-public-profile.json", "utf8"));
const snapshot = importLegacyProfile({ ...fixture, repositories: ["one", "two", "three"].map(name => ({
  ...fixture.repositories[0], name, hasCi: false, hasTests: false, hasUsageGuide: false
})) });
const id = snapshot.repositories[0]!.id;

test("all evaluated projects get unique actions and linked criteria outside the featured limit", () => {
  const report = replaySnapshot(snapshot, { maxRepositories: 1 });
  const actions = report.improvements!;
  expect(report.views.featuredRepositoryIds).toHaveLength(1);
  expect(new Set(actions.map(item => item.repositoryId)).size).toBe(3);
  expect(new Set(actions.map(item => item.repositoryId + "/" + item.action)).size).toBe(actions.length);
  const html = renderStaticReportHtml(report);
  expect(html).toContain('id="filters" hidden');
  const guide = actions.find(item => item.repositoryId === id && item.action === "usageGuide")!;
  expect(guide.criterionIds.length).toBeGreaterThan(1);
  for (const key of guide.criterionIds) {
    expect(html).toContain('href="#check-0-' + key + '"');
    expect(html).toContain('id="check-0-' + key + '"');
  }
  expect(guide.delta).toBe(simulateImprovements(snapshot, id, ["usageGuide"]).repository.delta);
  expect(replaySnapshot(snapshot, { includeTrace: false }).improvements).toEqual(actions);
});

test("combined additions replay without mutating observations or issuing a recorded report", () => {
  const before = JSON.stringify(snapshot);
  const result = simulateImprovements(snapshot, id, ["tests", "ci"]);
  expect(result.simulation).toBe(true);
  expect(result.changedCriteria.some(c => c.criterionId === "maintainability.tests-ci" && c.after === "met")).toBe(true);
  expect(result).not.toHaveProperty("reproduction");
  expect(result).not.toHaveProperty("schemaVersion");
  expect(JSON.stringify(snapshot)).toBe(before);
  for (const keys of [["ci", "ci"], ["__proto__"], ["createdAt"], []]) {
    expect(() => simulateImprovements(snapshot, id, keys)).toThrow();
  }
  expect(() => simulateImprovements(snapshot, "other", ["tests"])).toThrow();
  const unavailable = structuredClone(snapshot);
  unavailable.repositories[0]!.observations.ci = { state: "deferred", reason: "Not collected" };
  expect(() => simulateImprovements(unavailable, id, ["ci"])).toThrow("unmeasured");
});

test("simulate CLI only returns JSON even with automatic history enabled", async () => {
  const root = await mkdtemp(join(tmpdir(), "buildmarks-sim-"));
  try {
    const config = join(root, "settings.json");
    const input = join(root, "snapshot.json");
    await writeFile(config, '{"history":true}');
    await writeFile(input, JSON.stringify(snapshot));
    const output = await runBuildmarks(["simulate", input, "--config", config, "--repo", id, "--add", "ci,tests"]);
    expect(JSON.parse(output).simulation).toBe(true);
    expect(await readFile(input, "utf8")).toBe(JSON.stringify(snapshot));
    expect((await readdir(root)).sort()).toEqual(["settings.json", "snapshot.json"]);
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});

test("incremental simulation matches full replay across combined and already present additions", () => {
  const settings = { maxRepositories: 1 };
  const before = replaySnapshot(snapshot, settings);
  for (const actions of [["ci"], ["usageGuide", "tests", "ci"], ["readme", "license"]] as const) {
    const candidate = structuredClone(snapshot);
    const target = candidate.repositories[2]!;
    for (const key of actions) {
      const item = target.observations[key];
      if (item.state !== "observed") throw new Error("Missing fixture observation");
      item.value = true;
    }
    const after = replaySnapshot(candidate, settings);
    const result = simulateImprovements(snapshot, target.id, actions, settings);
    const original = before.evaluations.find(repo => repo.id === target.id)!;
    const updated = after.evaluations.find(repo => repo.id === target.id)!;
    expect(result.repository.after).toBe(updated.assessment.score);
    expect(result.profile.after).toBe(after.profile.assessment.score);
    expect(result.project?.after).toBe(updated.project?.assessment.score);
    const previous = new Map(original.trace!.decisions.map(d => [d.criterionId, d.status]));
    expect(result.changedCriteria).toEqual(updated.trace!.decisions.flatMap(({ criterionId, status }) =>
      status === previous.get(criterionId) ? [] : [{ criterionId, before: previous.get(criterionId), after: status }]));
  }
});
