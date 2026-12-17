import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { actionSettings, runAction } from "../src/cli/action";
import { compareTrees, reviewSummary } from "../src/cli/review";
import { resolveCommand } from "../src/cli/config";
import { sameCard } from "../src/cli/github-artifacts";

test("tree review separates missing observations and reuses unaffected checks", () => {
  const files = (paths: string[]) => paths.map(path => ({ path, size: 100, type: "blob" }));
  const common = ["package.json", "src/index.ts", "tests/index.test.ts"];
  const before = files([...common, "CONTRIBUTING.md"]);
  const after = files([...common, ".github/workflows/test.yml"]);
  const result = compareTrees(before, after);
  expect(result.improvements).toContain("maintainability.tests-ci");
  expect(result.regressions.some(id => id.includes("contribut"))).toBe(true);
  expect(result.unavailable).toContain("shipping.release");
  expect(result.regressions).not.toContain("shipping.release");
  expect(result.reusedChecks).toBeGreaterThan(0);
  expect(reviewSummary(result)).toContain("Regressed");
  expect(compareTrees(before, before).changed).toBe(false);
});

test("action and CLI use identical settings and review rejects incomplete commit IDs before reading configuration", async () => {
  const root = await mkdtemp(join(tmpdir(), "buildmarks-settings-"));
  try {
    const config = join(root, "settings.json");
    await writeFile(config, JSON.stringify({ username: "sample", history: true, collectionLevel: "standard" }));
    const settings = await actionSettings({ BUILDMARKS_CONFIG: config, BUILDMARKS_REPORT_OUTPUT: root,
      BUILDMARKS_REPORT_MODE: "summary" });
    const cli = await resolveCommand(["refresh", "--config", config, "--out", root, "--report-mode", "summary"]);
    expect(settings).toEqual(cli);
    await expect(runAction({ BUILDMARKS_BASE: "HEAD", BUILDMARKS_HEAD: "main",
      BUILDMARKS_CONFIG: join(root, "absent.json") })).rejects.toThrow("full commit SHA");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("only card generation dates can change without rewriting the SVG", () => {
  expect(sameCard("Public · 2026-01-01</text>", "Public · 2026-02-01</text>")).toBe(true);
  expect(sameCard("70/100", "71/100")).toBe(false);
});

test("action rejects a custom card overlapping history before collection or publication", async () => {
  const root = await mkdtemp(join(tmpdir(), "buildmarks-overlap-"));
  try {
    let requests = 0;
    for (const extension of ["svg", "html", "json"]) {
      const path = join(root, "buildmarks-history." + extension);
      await writeFile(path, "existing");
      await expect(runAction({ BUILDMARKS_USERNAME: "sample", BUILDMARKS_OUTPUT: path,
        BUILDMARKS_REPORT_OUTPUT: root, BUILDMARKS_HISTORY: "true" }, async () => {
        requests++;
        return Response.json([]);
      })).rejects.toThrow("Output destinations must be distinct");
      expect(await readFile(path, "utf8")).toBe("existing");
    }
    expect(requests).toBe(0);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
