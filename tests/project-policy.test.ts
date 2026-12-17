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
  expect(() => evaluateSnapshot(snapshot, { policy: limited, projectPolicies: rules() })).toThrow("omitted");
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
    expect(await readFile(join(root, "buildmarks-project.svg"), "utf8")).toContain("Custom");
    const saved = await readFile(report, "utf8");
    await writeFile(config, JSON.stringify(defaultProjectPolicies));
    await expect(verify()).rejects.toThrow("policy");
    await writeFile(config, "{}");
    await expect(evaluate()).rejects.toThrow();
    expect(await readFile(report, "utf8")).toBe(saved);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
