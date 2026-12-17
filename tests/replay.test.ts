import { digest } from "../src/evaluation/digest";
import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { comparePolicies, defaultPolicy, importLegacyProfile, renderPolicyComparisonHtml,
  replaySnapshot, verifyEvaluation, verifyEvaluationDetailed, type EvaluationPolicy } from "../src/index";
import { runOffline } from "../src/cli/offline";
import { privateLocalSignalVisibility } from "../src/legacy";

const fixture = JSON.parse(readFileSync("fixtures/example-public-profile.json", "utf8"));
const after: EvaluationPolicy = JSON.parse(readFileSync("fixtures/example-policy.json", "utf8"));

test("replay is network-free, survives JSON round trips and ignores object key order", () => {
  const snapshot = importLegacyProfile(fixture);
  const reordered = Object.fromEntries(Object.entries(snapshot).reverse()) as typeof snapshot;
  const original = globalThis.fetch;
  let requests = 0;
  try {
    globalThis.fetch = Object.assign(async () => {
      requests++;
      throw new Error("Unexpected API request");
    }, original);
    const options = { maxRepositories: 1, includeTrace: false };
    const report = replaySnapshot(snapshot, options);
    expect(replaySnapshot(reordered, options)).toEqual(report);
    expect(report.reproduction.resultHash).toMatch(/^sha256:[a-f0-9]{64}$/);
    expect(verifyEvaluation(snapshot, JSON.parse(JSON.stringify(report)))).toEqual({ ok: true });
    expect(comparePolicies(snapshot, { after }).evaluations).toHaveLength(2);
    expect(requests).toBe(0);
  } finally {
    globalThis.fetch = original;
  }
});

test("undated snapshots require a fixed time and equivalent offsets produce identical results", () => {
  const snapshot = importLegacyProfile({ ...fixture, generatedAt: undefined });
  expect(() => replaySnapshot(snapshot)).toThrow("--at");
  expect(() => comparePolicies(snapshot, { after })).toThrow("--at");
  const now = new Date("2026-05-28T09:00:00+09:00");
  const report = replaySnapshot(snapshot, { now });
  expect(report.reproduction.evaluatedAt).toBe("2026-05-28T00:00:00.000Z");
  expect(verifyEvaluation(snapshot, report).ok).toBe(true);
  expect(replaySnapshot(snapshot, { now: new Date(report.profile.generatedAt) })).toEqual(report);
  expect(() => replaySnapshot({ ...snapshot, collectedAt: "2026-05-28T09:00:00" })).toThrow("offset");
});

test("verification identifies changed input, policy, engine, result and missing records", () => {
  const snapshot = importLegacyProfile(fixture);
  const report = replaySnapshot(snapshot);
  const { reproduction, ...old } = report;
  expect(verifyEvaluation(snapshot, old)).toEqual({ ok: false, reason: "unrecorded" });
  expect(verifyEvaluation({ ...snapshot, username: "other" }, report)).toEqual({ ok: false, reason: "snapshot" });
  expect(verifyEvaluation(snapshot, { ...report, policy: after })).toEqual({ ok: false, reason: "policy" });
  expect(verifyEvaluation(snapshot, { ...report, reproduction: { ...reproduction, engineVersion: "1.0.0" } }))
    .toEqual({ ok: false, reason: "engine" });
  report.profile.assessment.score = 0;
  expect(verifyEvaluation(snapshot, report)).toEqual({ ok: false, reason: "result" });
});

test("comparison includes every repository, added or removed criteria and null-aware deltas", () => {
  const snapshot = importLegacyProfile(fixture);
  const result = comparePolicies(snapshot, { after });
  expect(result.before.reproduction.snapshotHash).toBe(result.after.reproduction.snapshotHash);
  expect(result.before.reproduction.evaluatedAt).toBe(result.after.reproduction.evaluatedAt);
  expect(renderPolicyComparisonHtml(result)).not.toContain("0/0 points");
  expect(result.overall).toEqual({ before: 73, after: 88, delta: 15 });
  expect(result.dimensions[0]).toMatchObject({ beforeWeight: 0.25, afterWeight: 0.4 });
  const reverse = comparePolicies(snapshot, { before: after, after: defaultPolicy });
  expect(reverse.overall.delta).toBe(-15);
  expect(reverse.evaluations[0]!.dimensions[0]!.checks.some(c => c.action === "added")).toBe(true);
  expect(result.evaluations[0]!.dimensions[0]!.checks.some(c => c.action === "removed")).toBe(true);
  const same = comparePolicies(snapshot, { after: defaultPolicy });
  expect(same.overall.delta).toBe(0);
  expect(same.before.reproduction.resultHash).toBe(same.after.reproduction.resultHash);
  const empty = comparePolicies(importLegacyProfile({ username: "empty", repositories: [],
    generatedAt: fixture.generatedAt }), { after });
  expect(empty.overall).toEqual({ before: null, after: null, delta: null });
  expect(() => comparePolicies(snapshot, { after: { ...after, criteria: ["invalid"] } })).toThrow();
});

test("private comparison keeps redaction and HTML escapes external text", () => {
  const snapshot = importLegacyProfile({ ...fixture, username: "<script>demo</script>",
    signalVisibility: privateLocalSignalVisibility, repositories: [{ ...fixture.repositories[0],
      visibility: "private", owner: "hidden-owner", redactedName: true, name: "Private repository 1", url: undefined }] });
  const comparison = comparePolicies(snapshot, { after });
  const html = renderPolicyComparisonHtml(comparison);
  expect(html).toContain("Private-local files");
  expect(html).not.toContain("<script>");
  expect(html + JSON.stringify(comparison)).not.toContain("hidden-owner");
});

test("offline CLI protects input and existing files on collisions or invalid policies", async () => {
  const directory = await mkdtemp(join(tmpdir(), "buildmarks-replay-"));
  try {
    const input = join(directory, "snapshot.json");
    const output = join(directory, "buildmarks-report.json");
    const policy = join(directory, "bad.json");
    await writeFile(input, JSON.stringify(importLegacyProfile(fixture)));
    await runOffline(["evaluate", input, "--out", directory]);
    const saved = await readFile(output, "utf8");
    expect(await runOffline(["verify", input, "--report", output])).toContain("Verified");
    await writeFile(policy, "null");
    await expect(runOffline(["evaluate", input, "--out", directory, "--policy", policy])).rejects.toThrow();
    await expect(runOffline(["evaluate", input, "--out", directory, "--at", "2026-02-30T00:00:00Z"])).rejects.toThrow();
    expect(await readFile(output, "utf8")).toBe(saved);
    await writeFile(output, JSON.stringify(after));
    await expect(runOffline(["evaluate", input, "--out", directory, "--policy", output])).rejects.toThrow("replace");
    expect(await readFile(output, "utf8")).toBe(JSON.stringify(after));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("detailed verification separates integrity, compatibility and semantic replay", () => {
  const snapshot = importLegacyProfile(fixture);
  const report = replaySnapshot(snapshot);
  const check = () => verifyEvaluationDetailed(snapshot, report);
  function seal() {
    const { resultHash, ...settings } = report.reproduction;
    report.reproduction.resultHash = digest({ ...report, reproduction: settings });
  }
  expect(check()).toEqual({ status: "verified" });
  report.reproduction.engineVersion = "9.0.0";
  expect(check()).toEqual({ status: "mismatch", reason: "result" });
  seal();
  expect(check()).toEqual({ status: "integrity-only" });
  expect(verifyEvaluationDetailed(snapshot, report, { policy: after })).toEqual({ status: "mismatch", reason: "policy" });
  expect(verifyEvaluationDetailed({ ...snapshot, username: "other" }, report)).toEqual({ status: "mismatch", reason: "snapshot" });
  const methodology = report.methodologyVersion;
  report.methodologyVersion = "99.0.0";
  seal();
  expect(check()).toEqual({ status: "incompatible" });
  report.methodologyVersion = methodology;
  report.reproduction.engineVersion = "1.6.0";
  delete report.improvements;
  delete report.profile.assessment.measurement;
  for (const repo of report.evaluations) {
    delete repo.assessment.measurement;
    if (repo.project) delete repo.project.assessment.measurement;
  }
  seal();
  expect(check()).toEqual({ status: "equivalent" });
  expect(verifyEvaluation(snapshot, report)).toEqual({ ok: false, reason: "engine" });
  report.profile.assessment.score = 999;
  seal();
  expect(check()).toEqual({ status: "mismatch", reason: "result" });
});

test("historical releases reproduce their original hashes on the shared fixture", () => {
  const { snapshot, records } = JSON.parse(readFileSync("tests/replay-golden.json", "utf8"));
  expect(records).toHaveLength(7);
  for (const { reproduction } of records) {
    const report = replaySnapshot(snapshot);
    if (["1.6.0", "1.7.0"].includes(reproduction.engineVersion)) delete report.improvements;
    if (reproduction.engineVersion === "1.6.0") {
      delete report.profile.assessment.measurement;
      for (const repo of report.evaluations) {
        delete repo.assessment.measurement;
        if (repo.project) delete repo.project.assessment.measurement;
      }
    }
    for (const action of report.improvements ?? []) delete action.projectDelta;
    report.reproduction = reproduction;
    expect(verifyEvaluationDetailed(snapshot, report)).toEqual({ status: "equivalent" });
    expect(verifyEvaluation(snapshot, report)).toEqual({ ok: false, reason: "engine" });
  }
});
