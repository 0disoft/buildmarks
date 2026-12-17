#!/usr/bin/env node
import { planImprovements, reviewImprovements, type ImprovementPlan, type PlanOptions } from "../evaluation/plan.js";
import { assertInputNotReplaced } from "./input-output.js";
import { reviewCommits, reviewSummary } from "./review.js";
import { runWorkspace } from "./workspace.js";
import { runPolicy } from "./policy-command.js";
import { planRefresh } from "../collector/refresh.js";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildmarksVersion, collectGitHubSnapshot, parseSnapshot, simulateImprovements, type GitHubCollectorFetch } from "../index.js";
import { privateLocalPublicCommitWarning } from "../shared/private-local-warning.js";
import { resolveCommand, type CommandSettings } from "./config.js";
import { initProject, doctor, checkDestinations, readPolicies } from "./setup.js";
import { isMainModule } from "./main.js";
import { renderGitHubArtifacts } from "./github-artifacts.js";
import { parseInstant } from "../evaluation/replay.js";
import { readJson, runOffline } from "./offline-command.js";
import { writeTextFilesAsSet } from "./write-output.js";

const help = `Buildmarks ${buildmarksVersion}
Usage: buildmarks <command> [options]

  workspace             init | refresh | report [--config file] [--out directory]
  policy                list | init --preset id | validate | explain --repo id | diff old.json new.json
  init [username]       Create config and workflow example [--no-workflow]
  plan [username]       Estimate requests from trusted local cache without GitHub access
  doctor                Check settings, paths, policies and API budget offline
  collect [username]    Save a GitHub snapshot only
  refresh [username]    Generate snapshot, profile card and HTML/JSON reports
  evaluate [snapshot]   Evaluate offline [--demo] [--project id] [--at ISO]
  compare [snapshot]    Compare policies [--before file] --after file [--at ISO]
  history [snapshot]    Track changes [--previous file | --store directory] [--since 90d] [--verify-store] [--maintenance-card 7d|30d]
  review                Compare --base SHA --head SHA [--policy file] [--fail-on-regression]
  improve [snapshot]    Plan [--repo id] [--limit n] [--effort low|medium|high] [--goal area] [--target n]
                        [--save file] or review --check plan.json --previous baseline.json
  simulate [snapshot]   Preview --repo id --add ci,tests [--at ISO] without writing files
  verify [snapshot]     Replay and verify [--report file] [--detailed]

Evaluate and refresh: --report-mode full|standard|summary|archive, --split-html
Settings: --config file, --out directory, --policy file, --project-policies file
Card: --layout compact|detailed, --theme auto|dark|light
Scheduling: --include ci,releases,activity,pulls,changelog --budget-mode balanced --resume
Details: --collection-level basic|standard|deep, --max-detail-requests N
Collection: --token value, --private-local, --max-api-requests N,
  --max-repositories-scanned N, --max-repositories-scored N, --activity-window-days N
Refresh: --mode full|incremental|force-refresh, --store directory, --no-history
Defaults: buildmarks.config.json in the working directory, output in out/buildmarks.`;

function historyArgs(settings: CommandSettings) {
  const previous = settings.flags.get("previous");
  return previous ? ["--previous", previous] : ["--store", settings.store];
}

export async function runCollection(settings: CommandSettings, fetcher?: GitHubCollectorFetch,
  svgPath = join(settings.output, "buildmarks.svg"), saveSnapshot = true) {
  const { username, output, collector, token, privateLocal, snapshot, command } = settings;
  if (!username) throw new Error("Specify a GitHub username or run buildmarks init <username>");
  const options = { ...(settings.include ? { include: settings.include } : {}), collectionLevel: settings.detail.level, maxDetailRequests: settings.detail.budget,
    policy: collector, privateLocal, ...(token ? { token } : {}), ...(fetcher ? { fetcher } : {}) };
  if (privateLocal) console.error(privateLocalPublicCommitWarning);
  if (command === "collect") {
    const result = await collectGitHubSnapshot({ ...options, username });
    await mkdir(output, { recursive: true });
    await writeTextFilesAsSet([{ path: snapshot, content: JSON.stringify(result, null, 2) + "\n" }]);
    return { message: snapshot };
  }
  const policies = await readPolicies(settings);
  const result = await renderGitHubArtifacts(username, svgPath, output, {
    ...options, ...settings.card, saveSnapshot: saveSnapshot || settings.autoHistory, splitHtml: settings.flags.has("split-html"), historyLink: settings.autoHistory, exportMode: settings.exportMode, refreshMode: settings.mode,
    ...(policies.policy ? { evaluationPolicy: policies.policy } : {}),
    ...(policies.projectPolicies ? { projectPolicies: policies.projectPolicies } : {})
  });
  if (!result.ok) throw new Error(result.error ?? "Refresh failed");
  const lines = [result.svgPath, result.htmlPath, result.jsonPath, snapshot];
  if (result.stats) lines.push(JSON.stringify(result.stats));
  if (settings.autoHistory) {
    const policy = settings.files.get("policy");
    const projects = settings.files.get("project-policies");
    const assignments = settings.files.get("assignments");
    try {
      lines.push(await runOffline(["history", snapshot, "--out", output, ...historyArgs(settings),
        ...(assignments ? ["--assignments", assignments] : []), ...(projects ? ["--project-policies", projects] : []), ...(policy ? ["--policy", policy] : [])]));
    } catch (error) {
      throw new Error("Report saved, but history failed: " + (error as Error).message);
    }
  }
  return { message: lines.join("\n"), result };
}

export async function runBuildmarks(args: readonly string[], fetcher?: GitHubCollectorFetch): Promise<string> {
  if (!args.length || args.includes("--help") || args[0] === "help" || args[0] === "-h") return help;
  if (args[0] === "--version" || args[0] === "-v") return buildmarksVersion;
  if (!process.versions.bun && Number(process.versions.node.split(".")[0]) < 22) {
    throw new Error("Buildmarks CLI requires Node.js 22 or later");
  }
  if (args[0] === "workspace") return runWorkspace(args.slice(1), fetcher);
  if (args[0] === "policy") return runPolicy(args.slice(1));
  const settings = await resolveCommand(args);
  const { command, output, flags, files } = settings;
  if (command === "init") return initProject(settings);
  if (command === "plan") {
    let cache = "";
    if (settings.mode === "incremental" && settings.username) {
      try { cache = await readFile(join(output, ".buildmarks-cache.json"), "utf8"); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    }
    return JSON.stringify(planRefresh({ username: settings.username ?? "", cache, policy: settings.collector,
      ...(settings.token ? { token: settings.token } : {}), ...(settings.include ? { include: settings.include } : {}),
      collectionLevel: settings.detail.level, maxDetailRequests: settings.detail.budget }), null, 2);
  }
  if (command === "review") {
    const result = reviewCommits(flags.get("base") ?? "", flags.get("head") ?? "", (await readPolicies(settings)).policy);
    if (flags.has("fail-on-regression") && result.regressions.length) throw new Error(reviewSummary(result));
    return JSON.stringify(result, null, 2);
  }
  if (command === "improve") {
    const snapshot = parseSnapshot(await readJson(settings.input));
    if (snapshot.signalVisibility?.reportVisibility === "private-local") console.error(privateLocalPublicCommitWarning);
    const policies = await readPolicies(settings);
    const check = flags.get("check");
    const previous = flags.get("previous");
    const save = flags.get("save");
    const filters: PlanOptions = {};
    for (const key of ["limit", "target"] as const) {
      const value = flags.get(key);
      if (value === undefined) continue;
      if (!/^\d+$/.test(value)) throw new Error("Expected integer --" + key);
      filters[key] = Number(value);
    }
    if (flags.has("repo")) filters.repositoryId = flags.get("repo")!;
    if (flags.has("goal")) filters.goal = flags.get("goal") as NonNullable<PlanOptions["goal"]>;
    if (flags.has("effort")) filters.effort = flags.get("effort") as NonNullable<PlanOptions["effort"]>;
    if (!!check !== !!previous || (check && Object.keys(filters).length)) {
      throw new Error("Review requires --check and --previous without planning filters");
    }
    const result = check && previous
      ? reviewImprovements(await readJson(check) as ImprovementPlan, parseSnapshot(await readJson(previous)), snapshot, policies)
      : planImprovements(snapshot, filters, policies);
    const json = JSON.stringify(result, null, 2);
    if (save) {
      for (const path of [settings.input, settings.configPath, ...files.values(), previous, check]) {
        if (path) await assertInputNotReplaced(path, [save]);
      }
      await writeTextFilesAsSet([{ path: save, content: json + "\n" }]);
    }
    return json;
  }
  if (command === "simulate") {
    const id = flags.get("repo");
    const additions = flags.get("add");
    if (!id || !additions) throw new Error("Expected --repo id --add ci,tests");
    const snapshot = parseSnapshot(await readJson(settings.input));
    if (snapshot.signalVisibility?.reportVisibility === "private-local") console.error(privateLocalPublicCommitWarning);
    const at = flags.get("at");
    return JSON.stringify(simulateImprovements(snapshot, id, additions.split(",").map(key => key.trim()), {
      ...await readPolicies(settings), ...(at ? { now: parseInstant(at) } : {})
    }), null, 2);
  }
  if (command !== "verify") await checkDestinations(settings);
  if (command === "doctor") return doctor(settings);
  if (command === "collect" || command === "refresh") return (await runCollection(settings, fetcher)).message;

  const demo = flags.has("demo");
  const input = demo ? fileURLToPath(new URL("../../fixtures/example-public-profile.json", import.meta.url)) : settings.input;
  const offline = [command === "compare" ? "compare-policies" : command, input];
  if (command === "verify") offline.push("--report", flags.get("report") ?? join(output, "buildmarks-report.json"));
  else offline.push("--out", output);
  if (flags.has("split-html")) offline.push("--split-html");
  if (flags.has("detailed")) offline.push("--detailed");
  if (command === "history") {
    offline.push(...historyArgs(settings));
    if (flags.has("since")) offline.push("--since", flags.get("since")!);
    if (flags.has("verify-store")) offline.push("--verify-store");
  }
  for (const [key, path] of files) offline.push("--" + key, path);
  for (const key of ["maintenance-card", "before-projects", "after-projects", "before", "after", "at", "project", "report-mode"]) {
    const value = flags.get(key);
    if (value) offline.push("--" + key, value);
  }
  return runOffline(offline, settings.card, demo, flags.has("out"));
}

if (isMainModule(import.meta.url)) {
  runBuildmarks(process.argv.slice(2)).then(console.log).catch(error => {
    const message = error instanceof Error ? error.message : "Command failed";
    const tokenIndex = process.argv.indexOf("--token");
    const token = tokenIndex < 0 ? undefined : process.argv[tokenIndex + 1]?.trim();
    console.error(token ? message.replaceAll(token, "[redacted]") : message);
    process.exitCode = 1;
  });
}
