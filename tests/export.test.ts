import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { exportReport, importLegacyProfile, replaySnapshot } from "../src/index";
import { resolveCommand } from "../src/cli/config";

test("compact exports share definitions, preserve nulls and leave full reports intact", async () => {
  const fixture = JSON.parse(readFileSync("fixtures/example-public-profile.json", "utf8"));
  const report = replaySnapshot(importLegacyProfile(fixture));
  const original = JSON.stringify(report);
  expect(exportReport(report)).toBe(report);
  for (const mode of ["summary", "standard", "archive"] as const) {
    const value = exportReport(report, mode);
    expect(value.schemaVersion).toBe("buildmarks-export/v1");
    expect(value).not.toHaveProperty("reproduction");
    expect(JSON.stringify(value).length).toBeLessThan(original.length * 0.4);
    if (mode === "summary") {
      expect(value).not.toHaveProperty("projects");
      continue;
    }
    if (!("projects" in value)) throw new Error("Missing projects");
    expect(new Set(value.definitions.map(item => item.id)).size).toBe(value.definitions.length);
    for (const [index, project] of value.projects.entries()) {
      const criteria = Object.values(report.evaluations[index]!.dimensions).flatMap(area => area.criteria);
      expect(project.checks.map(([key, , observed]) => [value.definitions[key]!.id, observed]))
        .toEqual(criteria.map(item => [item.criterionId, item.observed]));
    }
    if (mode === "archive") expect(value).toHaveProperty("sourceRecord", report.reproduction);
    else expect(value).toHaveProperty("improvements", report.improvements);
  }
  expect(JSON.stringify(report)).toBe(original);
  await expect(resolveCommand(["evaluate", "--report-mode", "invalid"])).rejects.toThrow("report mode");
});
