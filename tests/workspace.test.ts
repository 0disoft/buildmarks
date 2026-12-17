import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runBuildmarks } from "../src/cli/buildmarks";
import { replaySnapshot } from "../src/index";
import { analyzeWorkspace } from "../src/evaluation/workspace";

function repo(login: string, id: number) {
  return { id, name: "repo-" + id, owner: { login }, private: false, fork: false, archived: false,
    stargazers_count: 0, forks_count: 0, default_branch: "main", created_at: "2022-01-01T00:00:00Z",
    pushed_at: "2023-05-31T00:00:00Z", updated_at: "2023-05-31T00:00:00Z" };
}

test("workspace collects public owners once, preserves scores, replays offline and tracks sample changes", async () => {
  const root = await mkdtemp(join(tmpdir(), "buildmarks-space-"));
  try {
    const path = join(root, "config.json");
    const args = ["--config", path, "--out", root];
    const config = { name: "<Development>", accounts: ["sample"], organizations: ["team"],
      repositories: ["sample/repo-1", "more/repo-120", "more/repo-121"], exclude: ["sample/repo-2"],
      accountBudget: 320, totalBudget: 600 };
    await runBuildmarks(["workspace", "init", "--config", path]);
    await expect(runBuildmarks(["workspace", "init", "--config", path])).rejects.toThrow();
    await writeFile(path, JSON.stringify(config));
    const paths: string[] = [];
    const fetcher = async (url: string) => {
      const p = new URL(url).pathname;
      paths.push(p);
      if (p === "/users/sample/repos") return Response.json(Array.from({ length: 55 }, (_, i) => repo("sample", i+1)));
      if (p === "/orgs/team/repos") return Response.json([repo("team", 1), { ...repo("team", 119), private: true },
        ...Array.from({ length: 50 }, (_, i) => repo("team", i+56))]);
      if (p === "/repos/more/repo-120") return Response.json(repo("more", 120));
      if (p === "/repos/more/repo-121") return Response.json({}, { status: 404 });
      if (p.endsWith("/community/profile")) return Response.json({ files: {} });
      if (p.endsWith("/readme")) return new Response("Usage: sample");
      if (p.endsWith("/releases") || p.endsWith("/tags")) return Response.json([]);
      if (p.includes("/git/trees/")) return Response.json({ truncated: false, tree:
        ["package.json", "README.md", "src/index.ts"].map(path => ({ path, type: "blob", size: 60 })) });
      throw new Error("Unexpected request");
    };
    const run = () => runBuildmarks(["workspace", "refresh", ...args], fetcher);
    const read = async (name: string) => JSON.parse(await readFile(join(root, name), "utf8"));
    const html = await run();
    const result = await read("workspace-report.json");
    expect(result.projects).toHaveLength(105);
    expect(result.sources[2].status).toBe("partial");
    expect(result.requests).toBe(paths.length);
    expect(paths.some(p => /\/repo-(2|119)\//.test(p))).toBe(false);
    expect(await readFile(html, "utf8")).toContain("&lt;Development&gt;");
    expect((await readFile(join(root, "workspace-report.csv"), "utf8")).trim().split("\n")).toHaveLength(106);
    const hash = result.sources[0].hash.slice(7);
    const file = "snapshots/" + hash + ".json";
    const snapshot = await read(file);
    const single = replaySnapshot(snapshot);
    expect(result.projects[0].score).toBe(single.evaluations[0]!.assessment.score);
    expect(result.projects[0].projectScore).toBe(single.evaluations[0]!.project!.assessment.score);
    expect(result.projects[0].maintenanceCandidate).toBe(true);
    expect(analyzeWorkspace("demo", [snapshot, snapshot], []).summary.projects).toHaveLength(54);
    await runBuildmarks(["workspace", "report", ...args]);
    expect(await read("workspace-report.json")).toEqual(result);
    snapshot.repositories[0].visibility = "private";
    expect(() => analyzeWorkspace("demo", [snapshot], [])).toThrow("public");
    const manifest = await readFile(join(root, "workspace.json"), "utf8");
    await writeFile(path, JSON.stringify({ name: config.name, repositories: ["more/repo-121"] }));
    await expect(run()).rejects.toThrow("No workspace source collected");
    expect(await readFile(join(root, "workspace.json"), "utf8")).toBe(manifest);
    expect(await read("workspace-report.json")).toEqual(result);
    paths.length = 0;
    await writeFile(path, JSON.stringify({ ...config, totalBudget: 6, accountBudget: 6 }));
    await run();
    const limited = await read("workspace-report.json");
    expect(paths.length).toBeLessThanOrEqual(6);
    expect(limited.sources[1].status).toBe("budget");
    expect(limited.membership.noLongerObserved.length).toBeGreaterThan(0);
    const latest = limited.sources.find((s: {hash?: string}) => s.hash);
    await writeFile(join(root, "snapshots", latest.hash.slice(7) + ".json"), "{}");
    await expect(runBuildmarks(["workspace", "report", ...args])).rejects.toThrow();
    expect(await read("workspace-report.json")).toEqual(limited);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 30000);

test("workspace distinguishes a final HTTP failure from a blocked request", async () => {
  const root = await mkdtemp(join(tmpdir(), "buildmarks-budget-"));
  try {
    const config = join(root, "config.json");
    const run = () => runBuildmarks(["workspace", "refresh", "--config", config, "--out", root], async url => {
      const path = new URL(url).pathname;
      if (path === "/users/empty/repos") return Response.json([]);
      if (path === "/users/limited/repos") return Response.json([repo("limited", 1)]);
      return Response.json({}, { status: 429 });
    });
    await writeFile(config, JSON.stringify({ name: "test", accounts: ["blocked", "limited", "empty"], accountBudget: 1 }));
    await run();
    const saved = await readFile(join(root, "workspace-report.json"), "utf8");
    expect(JSON.parse(saved).sources).toMatchObject([
      { owner: "blocked", status: "failed", requests: 1 },
      { owner: "limited", status: "budget", requests: 1 },
      { owner: "empty", status: "ok", requests: 1 }
    ]);
    await writeFile(config, JSON.stringify({ name: "test", accounts: ["blocked"], accountBudget: 1 }));
    await expect(run()).rejects.toThrow("github_rate_limited (HTTP 429)");
    expect(await readFile(join(root, "workspace-report.json"), "utf8")).toBe(saved);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
