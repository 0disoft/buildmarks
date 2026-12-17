import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { defaultPolicy, evaluateSnapshot, importLegacyProfile, renderStaticReportHtml,
  renderUserSignalCard, type EvaluationReport } from "../src/index";
import { privateLocalSignalVisibility } from "../src/legacy";

const fixture = JSON.parse(readFileSync("fixtures/example-public-profile.json", "utf8"));
const repo = fixture.repositories[0];

test("every active criterion resolves to one decision, including unfeatured projects", () => {
  const snapshot = importLegacyProfile({ ...fixture, repositories: [
    { ...repo, repositoryKind: "library" },
    { ...repo, repositoryKind: "documentation", name: "manual" }
  ] });
  const report: EvaluationReport = JSON.parse(JSON.stringify(evaluateSnapshot(snapshot, { maxRepositories: 1 })));
  expect(report.views.featuredRepositoryIds).toHaveLength(1);
  const statuses = new Set<string>();
  for (const evaluation of report.evaluations) {
    const trace = evaluation.trace!;
    const criteria = Object.values(evaluation.dimensions).flatMap(dimension => dimension.criteria);
    expect(trace.decisions.map(item => item.criterionId)).toEqual(criteria.map(item => item.criterionId));
    for (const decision of trace.decisions) {
      statuses.add(decision.status);
      const criterion = criteria.find(item => item.criterionId === decision.criterionId)!;
      if (criterion.observed === null) {
        expect(decision.status).toBe(criterion.applicability === "not-applicable" ? "not-applicable" : "unavailable");
      } else {
        expect(decision.status).toBe(criterion.observed ? "met" : "unmet");
      }
      expect(decision.observationKeys.length === 0).toBe(decision.status === "not-applicable");
      for (const key of decision.observationKeys) expect(trace.observations[key]).toBeDefined();
    }
  }
  expect([...statuses].sort()).toEqual(["met", "not-applicable", "unavailable", "unmet"]);
  const html = renderStaticReportHtml(report);
  expect(html).toContain("example-builder/manual");
  expect(html).toContain("example-builder/usable-toolkit");
  expect(html).toContain("Release or tag only");
  expect(html).toContain("Not applicable");
});

test("only measured failures under the selected policy generate actionable suggestions", () => {
  const snapshot = importLegacyProfile({ ...fixture, repositories: [{ ...repo, hasTests: false, hasLicense: false }] });
  const policy = { ...defaultPolicy, id: "combined", criteria: ["maintainability.tests-ci", "shipping.release"] };
  const report = evaluateSnapshot(snapshot, { policy });
  expect(report.gaps.gaps).toEqual([expect.objectContaining({
    repositoryId: snapshot.repositories[0]!.id, missing: ["tests"], criterionIds: ["maintainability.tests-ci"]
  })]);
  const trace = report.evaluations[0]!.trace!;
  expect(trace.decisions[0]!.observationKeys).toEqual(["tests", "ci"]);
  expect(trace.observations).not.toHaveProperty("license");
  expect(trace.observations.tests).toMatchObject({ state: "observed", sourceId: "legacy", value: false });
  snapshot.repositories[0]!.observations.ci = { state: "deferred", reason: "Not collected" };
  const deferred = evaluateSnapshot(snapshot, { policy });
  expect(deferred.gaps.gaps).toEqual([]);
  expect(deferred.evaluations[0]!.trace!.decisions[0]!.status).toBe("unavailable");
});

test("trace-free reports still render with identical cards and scores", () => {
  const snapshot = importLegacyProfile(fixture);
  const full = evaluateSnapshot(snapshot);
  const compact = evaluateSnapshot(snapshot, { includeTrace: false });
  expect(compact.profile).toEqual(full.profile);
  expect(compact.gaps).toEqual(full.gaps);
  expect(renderUserSignalCard(compact)).toBe(renderUserSignalCard(full));
  expect(renderStaticReportHtml(compact)).not.toContain("Project checks");
  expect(compact.evaluations.every(item => !item.trace)).toBe(true);
});

test("trace output escapes untrusted text and never copies private free text or extra fields", () => {
  const snapshot = importLegacyProfile(fixture);
  const observations = snapshot.repositories[0]!.observations;
  observations.readme = { state: "unavailable", reason: "<script>test</script>" };
  const html = renderStaticReportHtml(evaluateSnapshot(snapshot));
  expect(html).not.toContain("<script>");
  expect(html).toContain("&lt;script&gt;");
  const local = importLegacyProfile({ ...fixture, signalVisibility: privateLocalSignalVisibility,
    repositories: [{ ...repo, url: undefined, name: "Private repository 1", visibility: "private", redactedName: true }] });
  const inputs = local.repositories[0]!.observations;
  inputs.readme = { state: "unavailable", reason: "sensitive-path" };
  if (inputs.codebaseShape.state === "observed") Object.assign(inputs.codebaseShape.value, { path: "sensitive-path" });
  const report = evaluateSnapshot(local);
  expect(JSON.stringify(report)).not.toContain("sensitive-path");
  expect(renderStaticReportHtml(report)).not.toContain("sensitive-path");
});

test("gaps and improvements link missing examples only to checks requiring examples", () => {
  const snapshot = importLegacyProfile({ ...fixture, repositories: [{
    ...repo, repositoryKind: "library",
    codebaseShape: { ...repo.codebaseShape, exampleFileCount: 0, testFileCount: 0, testToSourceRatio: 0 }
  }] });
  const expected = ["completeness.docs-examples", "maintainability.examples", "usability.docs-examples",
    "usability.examples", "usability.install-examples"];
  const policy = { ...defaultPolicy, id: "shape", criteria: [...expected, "maintainability.test-surface"] };
  const report = evaluateSnapshot(snapshot, { policy });
  const examples = report.improvements!.filter(item => item.action === "examples");
  expect(examples).toHaveLength(1);
  expect([...examples[0]!.criterionIds].sort()).toEqual(expected);
  expect(report.gaps.gaps.flatMap(gap => gap.criterionIds ?? []).sort()).toEqual(expected);
  for (const gap of report.gaps.gaps) expect(gap.missing).toEqual(["example or fixture files"]);
});
