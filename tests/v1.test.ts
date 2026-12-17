import { test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { defaultPolicy, evaluateSnapshot, importLegacyProfile, migrateLegacyInput,
  parseSnapshot, renderStaticReportHtml, renderUserSignalCard, type ObservationSnapshot } from "../src/index";
import { createStaticReport, privateLocalSignalVisibility } from "../src/legacy";

const fixture = JSON.parse(readFileSync("fixtures/example-public-profile.json", "utf8"));
const repo = fixture.repositories[0];

test("v2 preserves every evaluation and keeps all evidence references distinct across owners", () => {
  const snapshot = importLegacyProfile({ ...fixture, repositories: [repo, { ...repo, owner: "other" }] });
  const report = evaluateSnapshot(parseSnapshot(JSON.parse(JSON.stringify(snapshot))), { maxRepositories: 1 });
  expect(report.evaluations).toHaveLength(2);
  expect(report.views.featuredRepositoryIds).toHaveLength(1);
  expect(report.profile.selection.evaluatedCount).toBe(2);
  expect(report.profile.highlightIds.length).toBeGreaterThan(0);
  const records = report.evaluations.flatMap(item => item.evidence);
  const ids = new Set(records.map(item => item.id));
  expect(ids.size).toBe(records.length);
  for (const evaluation of report.evaluations) {
    const refs = Object.values(evaluation.dimensions).flatMap(d => d.criteria.flatMap(c => c.evidenceIds));
    expect(refs).toEqual(evaluation.evidence.map(item => item.id));
    expect(evaluation.evidence.every(item => item.repositoryId === evaluation.id)).toBe(true);
  }
  const restored = JSON.parse(JSON.stringify(report));
  expect(renderUserSignalCard(restored)).toContain("<svg");
  expect(renderStaticReportHtml(restored)).toContain("example-builder");
});

test("unavailable results have no numeric fallback or classification", () => {
  const report = evaluateSnapshot(importLegacyProfile({ ...fixture, repositories: [] }));
  expect(report.profile.assessment.score).toBeNull();
  expect(report.profile.signalType).toBeNull();
  expect(report.profile).not.toHaveProperty("overall");
  expect(renderStaticReportHtml(report)).toContain("Not scored");
  expect(report.evaluations).toHaveLength(0);
});

test("a measured negative retains zero and never becomes unavailable", () => {
  const snapshot = importLegacyProfile({ ...fixture, repositories: [{ ...repo, hasTests: false }] });
  const policy = { ...defaultPolicy, id: "test-check", criteria: ["maintainability.tests"] };
  const report = evaluateSnapshot(snapshot, { policy });
  expect(report.profile.assessment.score).toBe(0);
  expect(report.evaluations[0]!.assessment.score).toBe(0);
  expect(report.profile.resultStatus).not.toBe("unavailable");
  expect(renderStaticReportHtml(report)).toContain("Custom evaluation policy test-check");
});

test("migration preserves uncertainty and refuses to invent missing inputs", () => {
  const snapshot = importLegacyProfile({ ...fixture, activityAggregatesDeferred: true });
  const observations = snapshot.repositories[0]!.observations;
  expect(observations.releases.state).toBe("unavailable");
  expect(observations.tags.state).toBe("unavailable");
  expect(observations.issueResponseCount.state).toBe("deferred");
  expect(migrateLegacyInput(createStaticReport(fixture))).toMatchObject({ status: "recollection-required" });
  expect(() => migrateLegacyInput({ schemaVersion: "buildmarks-report/v9" })).toThrow();
});

test("rejects conflicting IDs and invalid observed values before scoring", () => {
  const snapshot = importLegacyProfile(fixture);
  snapshot.repositories[0]!.id = snapshot.repositories[1]!.id;
  expect(() => evaluateSnapshot(snapshot)).toThrow("duplicate repository ID");
  const broken: ObservationSnapshot = importLegacyProfile(fixture);
  Object.assign(broken.repositories[0]!.observations.readme, { value: "yes" });
  expect(() => parseSnapshot(broken)).toThrow();
});

test("private snapshot and report redact owner, URLs and source identifiers", () => {
  const snapshot = importLegacyProfile({ ...fixture, signalVisibility: privateLocalSignalVisibility,
    repositories: [{ ...repo, name: "Private repository 1", owner: "sensitive-owner",
      visibility: "private", redactedName: true, url: undefined }] });
  const repoSnapshot = snapshot.repositories[0]!;
  expect(repoSnapshot.id.startsWith("private:")).toBe(true);
  expect(JSON.stringify([snapshot, evaluateSnapshot(snapshot)])).not.toContain("sensitive-owner");
  repoSnapshot.id = "github:456";
  expect(() => evaluateSnapshot(snapshot)).toThrow();
});

test("policy selection reaches the evaluator and reserves the official policy identity", () => {
  const snapshot = importLegacyProfile(fixture);
  const policy = { ...defaultPolicy, criteria: ["maintainability.tests"] };
  expect(() => evaluateSnapshot(snapshot, { policy })).toThrow("distinct ID");
  const custom = evaluateSnapshot(snapshot, { policy: { ...policy, id: "tests-only" } });
  expect(custom.evaluations[0]!.dimensions.maintainability!.criteria).toHaveLength(1);
  expect(custom.evaluations[0]!.dimensions.shipping!.score).toBeNull();
  expect(() => evaluateSnapshot(snapshot, { policy: { ...policy, criteria: ["unknown"] } })).toThrow();
});
