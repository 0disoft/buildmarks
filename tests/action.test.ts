import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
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

test("Action reviews real commits and publishes diagnostics before enforcing the regression gate", async () => {
  const root = await mkdtemp(join(tmpdir(), "buildmarks-review-"));
  try {
    const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8", windowsHide: true }).trim();
    git("init", "--quiet");
    git("config", "user.name", "Buildmarks test");
    git("config", "user.email", "test@example.invalid");
    git("config", "commit.gpgsign", "false");
    await writeFile(join(root, "package.json"), "{}");
    await writeFile(join(root, "index.test.ts"), "export {};");
    git("add", "package.json", "index.test.ts");
    git("commit", "-qm", "Without CI");
    const withoutCI = git("rev-parse", "HEAD");
    await mkdir(join(root, ".github", "workflows"), { recursive: true });
    const workflow = ".github/workflows/check.yml";
    await writeFile(join(root, workflow), "name: Check");
    git("add", workflow);
    git("commit", "-qm", "With CI");
    const withCI = git("rev-parse", "HEAD");

    async function review(base: string, head: string, enforce: boolean) {
      const output = join(root, "outputs");
      const summary = join(root, "summary");
      await writeFile(output, "");
      await writeFile(summary, "");
      const child = Bun.spawn([process.execPath, join(import.meta.dir, "../src/cli/action.ts")], {
        cwd: root, stdout: "pipe", stderr: "pipe",
        env: { ...process.env, BUILDMARKS_BASE: base, BUILDMARKS_HEAD: head,
          BUILDMARKS_FAIL_ON_REGRESSION: String(enforce), GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: summary }
      });
      const code = await child.exited;
      return { code, error: await new Response(child.stderr).text(), output: await readFile(output, "utf8"),
        summary: await readFile(summary, "utf8") };
    }

    const blocked = await review(withCI, withoutCI, true);
    expect(blocked.code).toBe(1);
    expect(blocked.error).toContain("Observed project regressions");
    expect(blocked.output).toContain("changed=true");
    expect(blocked.output).toMatch(/^regressions=[1-9]\d*$/m);
    expect(blocked.summary).toMatch(/Regressed · .*maintainability.tests-ci/);
    expect(blocked.summary).toMatch(/Unavailable · .*shipping.release/);
    const advisory = await review(withCI, withoutCI, false);
    expect(advisory.code).toBe(0);
    expect(advisory.output).toBe(blocked.output);
    expect(advisory.summary).toBe(blocked.summary);
    const improved = await review(withoutCI, withCI, true);
    expect(improved.code).toBe(0);
    expect(improved.output).toContain("regressions=0");
    expect(improved.summary).toMatch(/Improved · .*maintainability.tests-ci/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 30000);
