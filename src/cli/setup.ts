import { constants } from "node:fs";
import { access, lstat, mkdir, stat } from "node:fs/promises";
import { basename, dirname, join, relative } from "node:path";
import { compilePolicy, type EvaluationPolicy } from "../evaluation/policy.js";
import { type ProjectPolicySet } from "../evaluation/project-policy.js";
import { buildmarksVersion, parseSnapshot, replaySnapshot } from "../index.js";
import { githubRequestPolicy } from "../collector/request-policy.js";
import type { CommandSettings } from "./config.js";
import { readJson, readProjectSet } from "./offline-command.js";
import { assertInputNotReplaced } from "./input-output.js";
import { withOutputLocks } from "./output-lock.js";
import { assertDistinctOutputIdentities, resolveRequiredPath, writeTextFilesAsSet } from "./write-output.js";

async function inspect(path: string) {
  try {
    return await lstat(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return undefined;
  }
}

export async function initProject(settings: CommandSettings) {
  const { root, configPath, username, output, flags } = settings;
  const config = { ...(username ? { username } : {}), output: relative(root, output).replaceAll("\\", "/") || ".",
    refresh: "incremental", history: false, card: settings.card };
  const files = [{ path: configPath, content: JSON.stringify(config, null, 2) + "\n" }];
  if (!flags.has("no-workflow")) {
    const file = basename(configPath);
    if (!/^[a-zA-Z0-9_.-]+$/.test(file)) throw new Error("Choose a simple config filename or --no-workflow");
    const workflow = `name: Buildmarks
on:
  workflow_dispatch:
  # Uncomment one schedule to refresh automatically (UTC)
  # schedule:
  #   - cron: "15 4 * * 1"  # Weekly
  #   - cron: "15 4 1 * *"  # Monthly
permissions:
  contents: read
jobs:
  profile:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - uses: actions/setup-node@v6
        with:
          node-version: 24
      - name: Generate public artifacts
        env:
          GH_TOKEN: \${{ github.token }}
        run: npm exec --yes --package=buildmarks@${buildmarksVersion} -- buildmarks refresh --config "${file}"${username ? "" : ' "$GITHUB_REPOSITORY_OWNER"'} --token "$GH_TOKEN"
`;
    files.push({ path: join(root, "buildmarks.workflow.example.yml"), content: workflow });
  }
  await mkdir(root, { recursive: true });
  const paths = files.map(file => file.path);
  await withOutputLocks(paths, {}, async locked => {
    for (const path of paths) {
      if (await inspect(path)) throw new Error("File already exists: " + path);
    }
    await writeTextFilesAsSet(files, undefined, locked);
  });
  return paths.join("\n") + "\nNext: buildmarks " + (username ? "refresh" : "evaluate --demo");
}

export async function readPolicies(settings: CommandSettings) {
  const profile = settings.files.get("policy");
  const projects = settings.files.get("project-policies");
  const policies: { policy?: EvaluationPolicy; projectPolicies?: ProjectPolicySet } = {};
  if (profile) {
    policies.policy = await readJson(profile) as EvaluationPolicy;
    compilePolicy(policies.policy);
  }
  if (projects) {
    policies.projectPolicies = await readProjectSet(projects, settings.files.get("assignments"));
  }
  return policies;
}

async function checkDirectory(path: string) {
  let ancestor = path;
  while (!(await inspect(ancestor))) {
    const parent = dirname(ancestor);
    if (parent === ancestor) throw new Error("No writable parent directory for " + path);
    ancestor = parent;
  }
  if (!(await stat(ancestor)).isDirectory()) throw new Error("Expected a directory: " + ancestor);
  await access(ancestor, constants.W_OK);
}

export async function checkDestinations(settings: CommandSettings, svgPath?: string) {
  const { command, output, configPath, files, store, autoHistory } = settings;
  const names: string[] = [];
  if (command === "collect" || command === "doctor" || command === "refresh" || settings.flags.has("demo")) {
    names.push("buildmarks-snapshot.json");
  }
  if (command === "doctor" || command === "refresh" || command === "evaluate") {
    names.push("buildmarks.svg", "buildmarks-report.html", settings.exportMode === "full"
      ? "buildmarks-report.json" : "buildmarks-report-" + settings.exportMode + ".json");
    if (settings.flags.has("split-html")) names.push("buildmarks-evidence.html");
    if (command === "doctor" || settings.flags.has("project")) names.push("buildmarks-project.svg");
    if (settings.mode !== "full" && command !== "evaluate") names.push(".buildmarks-cache.json");
  }
  if (command === "compare" || command === "doctor") names.push("buildmarks-comparison.json", "buildmarks-comparison.html");
  if (command === "history" || command === "doctor" || command === "refresh" && autoHistory) {
    names.push("buildmarks-history.svg", "buildmarks-history.json", "buildmarks-history.html");
  }
  const paths = names.map(name => svgPath !== undefined && name === "buildmarks.svg"
    ? resolveRequiredPath(svgPath, "Output SVG path") : join(output, name));
  if (svgPath !== undefined) await assertDistinctOutputIdentities(paths);
  for (const path of [configPath, ...files.values()]) await assertInputNotReplaced(path, paths);
  for (const path of paths) {
    const info = await inspect(path);
    if (info && !info.isFile()) throw new Error("Expected a regular output file: " + path);
  }
  await checkDirectory(output);
  if (autoHistory || command === "doctor" || (command === "history" && !settings.flags.has("previous"))) {
    await checkDirectory(store);
    await assertInputNotReplaced(store, paths);
  }
}

export async function doctor(settings: CommandSettings) {
  const policies = await readPolicies(settings);
  const { output, collector, mode, store, username, privateLocal, token, snapshot } = settings;
  const count = collector.limits.maxRepositoriesScannedPerProfile;
  const requests = Math.ceil(count / githubRequestPolicy.maximumPageSize) + count * 5 + (token ? 1 : 0);
  const budget = collector.limits.maxApiRequestsPerProfile;
  const lines = [
    `Buildmarks ${buildmarksVersion} · Node ${process.versions.node}`,
    `Account: ${username ?? "not configured (supply a username for live collection)"}`,
    `Scope: ${privateLocal ? "private-local" : "public"} · Mode: ${mode}`,
    `Output: ${output}`, `History: ${store}`,
    `Cache: ${mode === "full" ? "disabled" : join(output, ".buildmarks-cache.json")}`,
    `Estimated requests for ${count} repositories without cache: ${requests} · Budget: ${budget}`,
    "Estimate excludes retries and extra pages for filtered repositories."
  ];
  if (settings.detail.level !== "basic") {
    const selected = settings.include?.split(",").map(key => key.trim());
    const maximum = count * (selected ? selected.length + (selected.includes("activity") ? 15 : 0) +
      (selected.includes("changelog") && !selected.includes("releases") ? 1 : 0) : settings.detail.level === "deep" ? 20 : 3);
    lines.push("Additional requests (" + settings.detail.level + "): up to " + maximum +
      " before retries · Separate budget: " + settings.detail.budget);
  }
  if (requests > budget) lines.push("Warning: the request budget may produce a partial report.");
  if (await inspect(snapshot)) {
    const saved = parseSnapshot(await readJson(snapshot));
    if (username && saved.username.toLowerCase() !== username.toLowerCase()) throw new Error("Snapshot account differs from configuration");
    if (saved.signalVisibility?.reportVisibility === "private-local" && !privateLocal) {
      throw new Error("Private snapshot found in the public output directory");
    }
    if (saved.collectedAt) replaySnapshot(saved, policies);
    lines.push("Snapshot: valid");
  } else {
    lines.push("No snapshot yet. Repository assignments will be checked during evaluation.");
  }
  lines.push("Local checks passed. No GitHub requests made.");
  return lines.join("\n");
}
