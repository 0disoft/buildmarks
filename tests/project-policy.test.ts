import { analyzeHistory, comparePolicies, updateHistory } from "../src/index";
import { runBuildmarks } from "../src/cli/buildmarks";
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultPolicy, defaultProjectPolicies, evaluateSnapshot, importLegacyProfile, officialProjectPolicies,
  renderProjectPolicyCard, renderStaticReportHtml, replaySnapshot, verifyEvaluation,
  type ProjectPolicySet, type ProjectPolicy } from "../src/index";
import { privateLocalSignalVisibility } from "../src/legacy";
import { runOffline } from "../src/cli/offline";
import { digest } from "../src/evaluation/digest";

const fixture = JSON.parse(readFileSync("fixtures/example-public-profile.json", "utf8"));
const base = { ...fixture.repositories[0], repositoryKind: "library" };
const snapshot = importLegacyProfile({ ...fixture, repositories: [base] });
const id = snapshot.repositories[0]!.id;
const policy: ProjectPolicy = {
  id: "team", version: "1.0.0", dimensions: [
    { id: "test", label: "Testing", weight: 0.75, criteria: ["maintainability.tests-ci"] },
    { id: "conduct", label: "Conduct", weight: 0.25, criteria: ["stewardship.conduct"] }
  ]
};
function rules(custom = policy): ProjectPolicySet {
  return { ...defaultProjectPolicies, policies: [custom], byKind: { library: "developer-tool" },
    byRepository: { [id]: custom.id } };
}

test("automatic routing covers detected kinds without treating experiments as tools", () => {
  const kinds = ["library", "application", "documentation", "cli", "monorepo", "experiment", "general"];
  const data = importLegacyProfile({ ...fixture, repositories: kinds.map(kind => ({ ...base, name: kind, repositoryKind: kind })) });
  const result = evaluateSnapshot(data, { maxRepositories: 1 });
  expect(result.evaluations.map(repo => repo.project!.policyId)).toEqual([
    "library", "web-application", "documentation", "cli", "general", "general", "general"
  ]);
  expect(result.evaluations.every(repo => repo.project!.origin === "official")).toBe(true);
  expect(officialProjectPolicies).toHaveLength(6);
  expect(renderStaticReportHtml(result)).toContain("Project policies");
});

test("repository overrides kind, area weights affect only the project and real zero counts", () => {
  const standard = evaluateSnapshot(snapshot);
  const custom = evaluateSnapshot(snapshot, { projectPolicies: rules() });
  const project = custom.evaluations[0]!.project!;
  expect(project).toMatchObject({ policyId: "team", selectedBy: "repository", origin: "custom" });
  expect(project.dimensions.map(area => area.score)).toEqual([100, 0]);
  expect(project.assessment.score).toBe(75);
  expect(custom.profile).toEqual(standard.profile);
  expect(custom.evaluations[0]!.assessment).toEqual(standard.evaluations[0]!.assessment);
  const byKind = evaluateSnapshot(snapshot, { projectPolicies: { ...rules(), byRepository: {} } });
  expect(byKind.evaluations[0]!.project).toMatchObject({ policyId: "developer-tool", selectedBy: "kind" });
});

test("project dimensions retain unknown, inapplicable and capped results", () => {
  const custom = rules({ ...policy, dimensions: [
    { id: "unknown", label: "Release", weight: 0.2, criteria: ["shipping.release"] },
    { id: "readme", label: "Readme", weight: 0.8, criteria: ["usability.readme"] }
  ] });
  const report = evaluateSnapshot(snapshot, { projectPolicies: custom });
  const item = report.evaluations[0]!;
  expect(item.project!.assessment).toMatchObject({ score: 40, measurement: {
    resultStatus: "provisional", observedWeight: 0.8, missingDimensions: ["unknown"]
  } });
  expect(item.project!.assessment.measurement!.excludedWeight).toBeCloseTo(0.2);
  expect(renderProjectPolicyCard(item)).toContain("Provisional · 80% weight observed");
  expect(renderStaticReportHtml(report)).toContain("80% weight observed · Unavailable: unknown");
  expect(item.project!.dimensions[0]).toMatchObject({ applicability: "unavailable", score: null });
  expect(item.project!.dimensions[1]).toMatchObject({ presenceOnlyCapApplied: true, score: 40 });
  expect(renderProjectPolicyCard(item)).toContain("Excluded from score");
  const docs = importLegacyProfile({ ...fixture, repositories: [{ ...base, repositoryKind: "documentation" }] });
  const result = evaluateSnapshot(docs, { projectPolicies: rules() });
  expect(result.evaluations[0]!.project!.assessment.measurement).toMatchObject({
    observedWeight: 1, excludedWeight: 0, missingDimensions: []
  });
  expect(result.evaluations[0]!.project!.dimensions[0]!.applicability).toBe("not-applicable");
});

test("invalid configurations never substitute a default or execute code", () => {
  const first = policy.dimensions[0]!;
  for (const invalid of [
    { ...rules(), byKind: { library: "missing" } },
    { ...rules(), byRepository: { unknown: "library" } },
    { ...rules(), policies: [policy, policy] },
    rules({ ...policy, id: "library" }),
    rules({ ...policy, dimensions: [first, first] }),
    rules({ ...policy, dimensions: [{ ...first, weight: 0 }] }),
    rules({ ...policy, dimensions: [{ ...first, criteria: ["unknown"] }] }),
    rules({ ...policy, dimensions: [{ ...first, criteria: ["usability.readme", "completeness.readme"] }] }),
    { ...rules(), script: "throw new Error()" },
    { ...rules(), schemaVersion: "buildmarks-project-policies/v2" }
  ]) expect(() => evaluateSnapshot(snapshot, { projectPolicies: invalid as ProjectPolicySet })).toThrow();
  const limited = { ...defaultPolicy, id: "limited", criteria: ["shipping.release"] };
  expect(evaluateSnapshot(snapshot, { policy: limited }).evaluations[0]!.project).toBeUndefined();
  const combined = evaluateSnapshot(snapshot, { policy: limited, projectPolicies: rules() });
  expect(combined.profile).toEqual(evaluateSnapshot(snapshot, { policy: limited }).profile);
  expect(combined.evaluations[0]!.project).toEqual(evaluateSnapshot(snapshot, { projectPolicies: rules() }).evaluations[0]!.project);
});

test("verification binds external rules and recomputes scores even if a result hash is rewritten", () => {
  const projectPolicies = rules();
  const report = replaySnapshot(snapshot, { projectPolicies });
  expect(verifyEvaluation(snapshot, JSON.parse(JSON.stringify(report)), { projectPolicies, policy: defaultPolicy })).toEqual({ ok: true });
  expect(verifyEvaluation(snapshot, report, { projectPolicies: defaultProjectPolicies })).toEqual({ ok: false, reason: "policy" });
  expect(verifyEvaluation(snapshot, report, { policy: { ...defaultPolicy, id: "other" } })).toEqual({ ok: false, reason: "policy" });
  report.evaluations[0]!.project!.assessment.score = 99;
  const { resultHash, ...settings } = report.reproduction;
  report.reproduction.resultHash = digest({ ...report, reproduction: settings });
  expect(verifyEvaluation(snapshot, report)).toEqual({ ok: false, reason: "result" });
});

test("custom labels are escaped and private-local cards retain redaction", () => {
  const projectPolicies = rules({ ...policy, dimensions: [{ ...policy.dimensions[0]!, label: "<script>bad</script>" }] });
  const result = evaluateSnapshot(snapshot, { projectPolicies, includeTrace: false });
  const card = renderProjectPolicyCard(result.evaluations[0]!);
  expect(card).toContain("&lt;script&gt;");
  expect(renderStaticReportHtml(result)).not.toContain("<script>");
  const local = importLegacyProfile({ ...fixture, signalVisibility: privateLocalSignalVisibility,
    repositories: [{ ...base, owner: "sensitive-owner", name: "Private repository 1",
      url: undefined, visibility: "private", redactedName: true }] });
  const privateCard = renderProjectPolicyCard(evaluateSnapshot(local).evaluations[0]!);
  expect(privateCard).toContain("Private-local");
  expect(privateCard).not.toContain("sensitive-owner");
});

test("CLI saves matched artifacts, rejects policy substitution and preserves the original files", async () => {
  const root = await mkdtemp(join(tmpdir(), "buildmarks-project-"));
  try {
    const input = join(root, "snapshot.json");
    const config = join(root, "rules.json");
    const report = join(root, "buildmarks-report.json");
    await writeFile(input, JSON.stringify(snapshot));
    await writeFile(config, JSON.stringify(rules()));
    const evaluate = () => runOffline(["evaluate", input, "--project-policies", config, "--project", id, "--out", root]);
    const verify = () => runOffline(["verify", input, "--report", report, "--project-policies", config]);
    await evaluate();
    expect(await verify()).toContain("Matched external project policies");
    const detailed = () => runBuildmarks(["verify", input, "--report", report, "--project-policies", config, "--detailed"]);
    expect(JSON.parse(await detailed())).toEqual({ status: "verified" });
    await expect(runOffline(["verify", input, "--detailed", "--report", report, "--detailed"])).rejects.toThrow();
    const mapping = join(root, "assignments.json");
    await writeFile(mapping, JSON.stringify({ [id]: "cli" }));
    await expect(runOffline(["verify", input, "--report", report, "--assignments", mapping]))
      .rejects.toThrow("Assignments require --project-policies");
    await expect(runOffline(["verify", input, "--report", report, "--project-policies", config, "--assignments", mapping]))
      .rejects.toThrow("policy");
    expect(await readFile(join(root, "buildmarks-project.svg"), "utf8")).toContain("Custom");
    const saved = await readFile(report, "utf8");
    await writeFile(config, JSON.stringify(defaultProjectPolicies));
    await expect(verify()).rejects.toThrow("policy");
    await expect(detailed()).rejects.toThrow('"reason":"policy"');
    await writeFile(config, "{}");
    await expect(evaluate()).rejects.toThrow();
    expect(await readFile(report, "utf8")).toBe(saved);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("every preset remains independent of restricted profile checks and replays", () => {
  const limited = { ...defaultPolicy, id: "limited", criteria: ["maintainability.tests"] };
  const profile = replaySnapshot(snapshot, { policy: limited }).profile;
  for (const preset of officialProjectPolicies) {
    const projectPolicies = { ...defaultProjectPolicies, byRepository: { [id]: preset.id } };
    const result = replaySnapshot(snapshot, { policy: limited, projectPolicies });
    expect(result.profile).toEqual(profile);
    expect(result.evaluations[0]!.project).toEqual(replaySnapshot(snapshot, { projectPolicies }).evaluations[0]!.project);
    expect(verifyEvaluation(snapshot, result, { policy: limited, projectPolicies })).toEqual({ ok: true });
  }
});

test("policy changes expose criteria and suppress deltas while history reuses matching policies", () => {
  const next = rules({ ...policy, version: "2.0.0", dimensions: [
    { ...policy.dimensions[0]!, criteria: ["maintainability.ci"] }
  ] });
  const diff = comparePolicies(snapshot, { after: defaultPolicy, beforeProjects: rules(), afterProjects: next });
  const change = diff.evaluations[0]!.project!;
  expect(change.comparable).toBe(false);
  expect(change.dimensions[0]).toMatchObject({ delta: null, added: ["maintainability.ci"], removed: ["maintainability.tests-ci"] });
  const second = importLegacyProfile({ ...fixture, generatedAt: "2027-01-02T00:00:00Z", repositories: [{ ...base, hasTests: false }] });
  const days = [snapshot, second];
  const cold = updateHistory(days, defaultPolicy, undefined, rules());
  expect(cold.report.intervals[0]!.projects[0]!.project!.comparable).toBe(true);
  const changed = updateHistory(days, defaultPolicy, cold.cache, next);
  expect(changed.stats.reusedIntervals).toBe(0);
  expect(changed.report).toEqual(analyzeHistory(days, defaultPolicy, next));
  const reclassified = importLegacyProfile({ ...fixture, generatedAt: "2027-01-02T00:00:00Z",
    repositories: [{ ...base, repositoryKind: "documentation" }] });
  const transition = analyzeHistory([snapshot, reclassified], defaultPolicy, rules()).intervals[0]!.projects[0]!.project!;
  expect(transition).toMatchObject({ beforeKind: "library", afterKind: "documentation", comparable: false });
  expect(transition.dimensions.every(area => area.delta === null)).toBe(true);
});

test("policy CLI validates reusable mappings, explains routing and never overwrites a preset", async () => {
  const root = await mkdtemp(join(tmpdir(), "buildmarks-policy-"));
  try {
    const file = join(root, "rules.json");
    const data = join(root, "snapshot.json");
    const assignments = join(root, "map.json");
    await writeFile(data, JSON.stringify(snapshot));
    await writeFile(assignments, JSON.stringify({ [id]: "cli", "github:777": "general" }));
    const run = (...args: string[]) => runBuildmarks(["policy", ...args, "--project-policies", file]);
    expect(JSON.parse(await runBuildmarks(["policy", "list"]))).toHaveLength(6);
    await run("init", "--preset", "library");
    await expect(run("init", "--preset", "cli")).rejects.toThrow();
    expect(JSON.parse(await run("explain", "--snapshot", data, "--repo", id)).project.policyId).toBe("custom-library");
    await expect(run("validate", "--snapshot", data, "--assignments", assignments)).rejects.toThrow("Unknown project repository");
    await writeFile(file, JSON.stringify({ ...defaultProjectPolicies, ignoreMissingRepositories: true }));
    expect(await run("validate", "--snapshot", data, "--assignments", assignments)).toContain("Valid");
    expect(JSON.parse(await run("explain", "--snapshot", data, "--repo", id, "--assignments", assignments)).project.policyId).toBe("cli");
    expect(JSON.parse(await runBuildmarks(["policy", "diff", file, file])).changes).toEqual([]);
    await runBuildmarks(["compare", data, "--after-projects", file, "--out", root]);
    expect(await readFile(join(root, "buildmarks-comparison.html"), "utf8")).toContain("Project policy");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
