import { afterEach, expect, test } from "bun:test";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runBuildmarks } from "../src/cli/buildmarks";
import { resolveCommand } from "../src/cli/config";
import { defaultPolicy } from "../src/index";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function project(settings?: object) {
  const root = await mkdtemp(join(tmpdir(), "buildmarks-cli-"));
  roots.push(root);
  const config = join(root, "custom.json");
  if (settings) await writeFile(config, JSON.stringify(settings));
  return { root, config, args: ["--config", config] };
}

test("init writes a manual read-only workflow once and preserves existing files", async () => {
  const { root, config, args } = await project();
  const workflow = join(root, "buildmarks.workflow.example.yml");
  await writeFile(workflow, "keep");
  await expect(runBuildmarks(["init", ...args])).rejects.toThrow("already exists");
  expect(await readdir(root)).toEqual(["buildmarks.workflow.example.yml"]);
  await runBuildmarks(["init", "sample", ...args, "--no-workflow"]);
  expect(await readFile(workflow, "utf8")).toBe("keep");
  await expect(runBuildmarks(["init", "other", ...args])).rejects.toThrow("already exists");
  expect(JSON.parse(await readFile(config, "utf8")).username).toBe("sample");
  const second = await project();
  await runBuildmarks(["init", ...second.args]);
  const yaml = await readFile(join(second.root, "buildmarks.workflow.example.yml"), "utf8");
  expect(yaml).toContain('refresh --config "custom.json" "$GITHUB_REPOSITORY_OWNER"');
  expect(yaml).toContain("workflow_dispatch:");
  expect(yaml).toContain("contents: read");
});

test("command overrides config and resolves configured paths from its directory", async () => {
  const { args, root } = await project({ username: "sample", output: "result", refresh: "incremental",
    maxApiRequests: 20, card: { layout: "detailed", theme: "dark" }, policy: "rules.json" });
  const value = await resolveCommand(["refresh", "other", ...args, "--theme", "light", "--max-api-requests", "42"]);
  expect(value.username).toBe("other");
  expect(value.output).toBe(join(root, "result"));
  expect(value.files.get("policy")).toBe(join(root, "rules.json"));
  expect(value.card).toEqual({ layout: "detailed", theme: "light" });
  expect(value.collector.limits.maxApiRequestsPerProfile).toBe(42);
  expect(value.mode).toBe("incremental");
  expect((await resolveCommand(["compare", ...args])).files.size).toBe(0);
  await expect(resolveCommand(["refresh", ...args, "--private-local"])).rejects.toThrow("explicit");
});

test("doctor rejects malformed settings, bad policies and output collisions before writing", async () => {
  const { root, config, args } = await project();
  for (const value of [{ token: "secret" }, { card: { layout: "small" } }, { maxApiRequests: 0 },
    { history: "yes" }, { policy: "missing" }, { username: "../bad" }, { refresh: "unknown" }]) {
    await writeFile(config, JSON.stringify(value));
    await expect(runBuildmarks(["doctor", ...args])).rejects.toThrow();
  }
  expect(await readdir(root)).toEqual(["custom.json"]);
  const path = join(root, "buildmarks-snapshot.json");
  await writeFile(path, '{"output":"."}');
  await expect(runBuildmarks(["collect", "sample", "--config", path])).rejects.toThrow("replace");
  expect(await readFile(path, "utf8")).toBe('{"output":"."}');
});

test("doctor, demo, verify and compare run offline", async () => {
  const { root, args } = await project({ output: "result", maxApiRequests: 5 });
  const offline = (...flags: string[]) => runBuildmarks([...flags, ...args], async () => { throw Error("network"); });
  expect(await offline("doctor")).toContain("Warning:");
  expect(await readdir(root)).toEqual(["custom.json"]);
  await offline("evaluate", "--demo", "--layout", "detailed");
  const demo = join(root, "result", "demo");
  expect(await readFile(join(demo, "buildmarks.svg"), "utf8")).toContain('width="760"');
  expect(await offline("verify", "--out", demo)).toContain("Verified");
  expect(JSON.parse(await offline("verify", "--out", demo, "--detailed"))).toEqual({ status: "verified" });
  expect(await offline("doctor", "--out", demo)).toContain("Snapshot: valid");
  await expect(offline("doctor", "other", "--out", demo)).rejects.toThrow("account");
  const policy = join(root, "policy.json");
  await writeFile(policy, JSON.stringify(defaultPolicy));
  expect(await offline("compare", "--out", demo, "--after", policy)).toContain("buildmarks-comparison.html");
});
