import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { defaultPolicy, defaultProjectPolicies, importLegacyProfile, planImprovements, replaySnapshot,
  reviewImprovements, simulateImprovements, renderStaticReportHtml } from "../src/index";
import { runBuildmarks } from "../src/cli/buildmarks";

const fixture = JSON.parse(readFileSync("fixtures/example-public-profile.json", "utf8"));
function sample(day: number, ci = false, tests = false) {
  return importLegacyProfile({ ...fixture, generatedAt: new Date(Date.UTC(2026, 10, day)).toISOString(),
    repositories: [{ ...fixture.repositories[0], repositoryKind: "library", hasCi: ci, hasTests: tests, hasCodeOfConduct: false }] });
}
const baseline = sample(1);
const repositoryId = baseline.repositories[0]!.id;
const policies = {
  policy: { ...defaultPolicy, id: "limited", criteria: defaultPolicy.criteria.filter(id =>
    !id.includes("conduct") && !id.includes("community") && !id.startsWith("maintainability.")) },
  projectPolicies: { ...defaultProjectPolicies, byKind: { library: "team" }, policies: [{
    id: "team", version: "1.0.0", dimensions: [
      { id: "tests", label: "Automation", weight: 0.7, criteria: ["maintainability.tests-ci"] },
      { id: "conduct", label: "Conduct", weight: 0.3, criteria: ["stewardship.conduct"] }
    ]
  }] }
};

test("project-only failures retain evidence and contribute separate improvement estimates", () => {
  const report = replaySnapshot(baseline, policies);
  const actions = report.improvements!.filter(item => item.action === "codeOfConduct");
  expect(actions).toHaveLength(1);
  expect(actions[0]!.changedCriteria).toContain("stewardship.conduct");
  expect(actions[0]!.delta).toBe(0);
  const simulation = simulateImprovements(baseline, repositoryId, ["codeOfConduct"], policies);
  expect(actions[0]!.projectDelta).toBe(simulation.project!.delta);
  expect(actions[0]!.projectDelta).toBeGreaterThan(0);
  expect(simulation.changedCriteria.map(item => item.criterionId)).toContain("stewardship.conduct");
  expect(renderStaticReportHtml(report)).toContain('id="check-0-stewardship.conduct"');
});

test("joint prediction matches replay and distinguishes observed, missing and partial evidence", () => {
  const saved = JSON.stringify(baseline);
  const plan = planImprovements(baseline, { repositoryId, goal: "maintainability", limit: 2 }, policies);
  expect(plan.actions.map(action => action.action).sort()).toEqual(["ci", "tests"]);
  const completed = sample(2, true, true);
  const expected = replaySnapshot(sample(1, true, true), policies);
  expect(plan.forecast.profile.after).toBe(expected.profile.assessment.score);
  expect(plan.forecast.repositories[0]!.project.after).toBe(expected.evaluations[0]!.project!.assessment.score);
  expect(plan.forecast.repositories[0]!.project.delta).toBeGreaterThan(0);
  const verified = reviewImprovements(plan, baseline, completed, { projectPolicies: defaultProjectPolicies });
  expect(verified.counts.completed).toBe(2);
  expect(verified.repositories[0]!.observed?.project.delta).toBe(plan.forecast.repositories[0]!.project.delta);
  expect(verified.repositories[0]!.policyEffect?.project.after).toBe(replaySnapshot(completed).evaluations[0]!.project!.assessment.score);
  expect(reviewImprovements(plan, baseline, sample(2, true)).counts).toMatchObject({ partial: 1, incomplete: 1 });
  completed.repositories[0]!.observations.ci = { state: "deferred", reason: "missing" };
  const review = reviewImprovements(plan, baseline, completed);
  expect(review.scopeChanged).toBe(true);
  expect(review.observed.delta).toBeNull();
  expect(review.counts.unavailable).toBeGreaterThan(0);
  expect(() => reviewImprovements(plan, baseline, baseline)).toThrow("later");
  expect(() => reviewImprovements({ ...plan, actions: [] }, baseline, completed)).toThrow("Invalid plan");
  expect(JSON.stringify(baseline)).toBe(saved);
});

function pairedSnapshot({ firstReadme = false, automation = false } = {}) {
  return importLegacyProfile({ ...fixture, repositories: [0, 1].map(index => ({
    ...fixture.repositories[index], repositoryKind: "library", hasLicense: false,
    hasReadme: index === 0 && firstReadme,
    hasCi: automation,
    hasTests: automation
  })) });
}

const projectOptions = { projectPolicies: defaultProjectPolicies };

test("profile target stops at equality across repositories and matches a full replay", () => {
  const snapshot = pairedSnapshot();
  const expected = replaySnapshot(pairedSnapshot({ automation: true }), projectOptions);
  const target = expected.profile.assessment.score!;
  const limited = planImprovements(snapshot, { target, limit: 3 }, projectOptions);
  expect(limited.forecast.targetReached).toBe(false);
  expect(limited.forecast.profile.after).toBeLessThan(target);

  const plan = planImprovements(snapshot, { target }, projectOptions);
  expect(plan.forecast.targetReached).toBe(true);
  expect(plan.forecast.profile.after).toBe(target);
  expect(plan.actions).toHaveLength(4);
  expect(plan.forecast.repositories).toHaveLength(2);
  for (const repo of expected.evaluations) {
    const actions = plan.actions.filter(item => item.repositoryId === repo.id);
    expect(actions.map(item => item.action).sort()).toEqual(["ci", "tests"]);
    expect(plan.forecast.repositories.find(item => item.id === repo.id)).toMatchObject({
      common: { after: repo.assessment.score }, project: { after: repo.project!.assessment.score }
    });
  }
});

test("repository target stops on common score even when profile and project remain below it", () => {
  const snapshot = pairedSnapshot();
  const id = snapshot.repositories[0]!.id;
  const target = 65;
  const expected = replaySnapshot(pairedSnapshot({ firstReadme: true }), projectOptions);
  const repo = expected.evaluations.find(item => item.id === id)!;
  expect(repo.assessment.score).toBeGreaterThan(target);
  expect(repo.project!.assessment.score).toBeLessThan(target);
  expect(expected.profile.assessment.score).toBeLessThan(target);

  const plan = planImprovements(snapshot, { repositoryId: id, target }, projectOptions);
  expect(plan.actions).toHaveLength(1);
  expect(plan.actions[0]).toMatchObject({ repositoryId: id, action: "readme" });
  expect(plan.forecast.targetReached).toBe(true);
  expect(plan.forecast.profile.after).toBe(expected.profile.assessment.score);
  expect(plan.forecast.repositories).toHaveLength(1);
  expect(plan.forecast.repositories[0]).toMatchObject({
    id, common: { after: repo.assessment.score }, project: { after: repo.project!.assessment.score }
  });
});

test("improve CLI validates constraints, protects inputs and reviews saved plans", async () => {
  const root = await mkdtemp(join(tmpdir(), "buildmarks-plan-"));
  try {
    const input = join(root, "before.json");
    const current = join(root, "after.json");
    const output = join(root, "plan.json");
    await writeFile(input, JSON.stringify(baseline));
    await writeFile(current, JSON.stringify(sample(2, true, true)));
    const run = (...args: string[]) => runBuildmarks(["improve", input, ...args]);
    const plan = JSON.parse(await run("--effort", "low", "--limit", "1", "--save", output));
    expect(plan.actions).toHaveLength(1);
    expect(plan.actions[0].effort).toBe("low");
    expect(JSON.parse(await readFile(output, "utf8"))).toEqual(plan);
    const review = JSON.parse(await runBuildmarks(["improve", current, "--check", output, "--previous", input]));
    expect(review.planChecksum).toBe(plan.checksum);
    expect(JSON.parse(await run("--repo", repositoryId, "--target", "0")).actions).toEqual([]);
    await expect(run("--limit", "0")).rejects.toThrow("Limit");
    await expect(run("--effort", "tiny")).rejects.toThrow("Invalid");
    await expect(run("--save", input)).rejects.toThrow("replace");
    expect(await readFile(input, "utf8")).toBe(JSON.stringify(baseline));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
