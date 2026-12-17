import { renderStaticReportHtml, renderEvidencePage } from "../reporter/static-report.js";
import { compileProjectPolicies } from "../evaluation/project-policy.js";
import { defaultPolicy } from "../evaluation/policy.js";
import { exportReport, reportMode } from "../evaluation/export.js";
import { runHistory } from "./history.js";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { comparePolicies, importLegacyProfile, parseSnapshot, renderProjectPolicyCard, renderPolicyComparisonHtml,
  replaySnapshot, renderUserSignalCard, verifyEvaluation, verifyEvaluationDetailed, type RenderCardOptions, type EvaluationPolicy, type ProjectPolicySet, type EvaluationReport } from "../index.js";
import { parseInstant } from "../evaluation/replay.js";
import { isMissingOptionValue } from "./args.js";
import { assertInputNotReplaced } from "./input-output.js";
import { resolveRequiredPath, writeTextFilesAsSet } from "./write-output.js";
import { privateLocalPublicCommitWarning } from "../shared/private-local-warning.js";

const usage = `evaluate <snapshot.json> [--split-html] [--policy file] [--project-policies file] [--project id] [--at ISO] [--out directory]
compare-policies <snapshot.json> [--before file] --after file [--at ISO] [--out directory]
history <snapshot.json> (--previous file | --store directory) [--since 90d] [--verify-store] [--maintenance-card 7d|30d] [--policy file] [--out directory]
verify <snapshot.json> --report file [--policy file] [--project-policies file]`;

export async function readJson(path: string): Promise<unknown> {
  const source = await readFile(path, "utf8");
  try {
    return JSON.parse(source);
  } catch {
    throw new Error("Invalid JSON input");
  }
}

export async function readProjectSet(path: string, assignments?: string) {
  const set = await readJson(path) as ProjectPolicySet;
  const combined = { ...set };
  if (assignments) {
    const mapping = await readJson(assignments) as Record<string, string>;
    if (!mapping || typeof mapping !== "object" || Array.isArray(mapping)) throw new Error("Expected a repository assignment map");
    combined.byRepository = { ...set.byRepository, ...mapping };
  }
  compileProjectPolicies(combined, new Set(Object.keys(combined.byRepository ?? {})));
  return combined;
}

export async function runOffline(args: readonly string[], card?: RenderCardOptions, demo = false, explicitOutput = args.includes("--out")): Promise<string> {
  const [command, input, ...flags] = args;
  if (!input || isMissingOptionValue(input) || !["evaluate", "compare-policies", "verify", "history"].includes(command ?? "")) {
    throw new Error(usage);
  }
  const allowed = command === "history" ? ["--maintenance-card", "--since", "--project-policies", "--store", "--previous", "--policy", "--out"] :
    command === "verify" ? ["--report", "--policy", "--project-policies"] :
    command === "evaluate" ? ["--report-mode", "--policy", "--project-policies", "--project", "--out", "--at"] : ["--before-projects", "--after-projects", "--before", "--after", "--out", "--at"];
  if (allowed.includes("--project-policies")) allowed.push("--assignments");
  const options = new Map<string, string>();
  for (let i = 0; i < flags.length;) {
    const key = flags[i]!;
    const isSwitch = (command === "history" && key === "--verify-store") ||
      (command === "evaluate" && key === "--split-html") ||
      (command === "verify" && key === "--detailed");
    if (isSwitch && !options.has(key)) {
      options.set(key, "true");
      i++;
      continue;
    }
    if (!allowed.includes(key) || options.has(key) || isMissingOptionValue(flags[i + 1])) throw new Error(usage);
    options.set(key, flags[i + 1]!);
    i += 2;
  }
  const value = await readJson(input);
  const snapshot = demo ? importLegacyProfile(value) : parseSnapshot(value);
  if (!explicitOutput && command !== "verify" && snapshot.signalVisibility?.reportVisibility === "private-local") {
    throw new Error("Private-local output requires an explicit --out directory");
  }
  const inputs = [input];
  const projectPath = options.get("--project-policies");
  const projectOptions: { projectPolicies?: ProjectPolicySet } = {};
  const assignments = options.get("--assignments");
  if (assignments && !projectPath) throw new Error("Assignments require --project-policies");
  if (assignments) inputs.push(assignments);
  if (projectPath) {
    inputs.push(projectPath);
    projectOptions.projectPolicies = await readProjectSet(projectPath, assignments);
  }
  if (command === "verify") {
    const path = options.get("--report");
    if (!path) throw new Error(usage);
    const expected = await policy("--policy");
    const report = await readJson(path) as EvaluationReport;
    const policies = { ...projectOptions, ...(expected ? { policy: expected } : {}) };
    if (options.has("--detailed")) {
      const result = verifyEvaluationDetailed(snapshot, report, policies);
      if (result.status === "verified" || result.status === "equivalent") return JSON.stringify(result);
      throw new Error(JSON.stringify(result));
    }
    const result = verifyEvaluation(snapshot, report, policies);
    if (!result.ok) throw new Error("Verification failed: " + result.reason);
    const checked = [expected && "profile policy", projectPath && "project policies"].filter(Boolean);
    return "Verified snapshot, policy and replayed result." +
      (checked.length ? " Matched external " + checked.join(" and ") + "." : " Used embedded policies.");
  }
  const directory = resolveRequiredPath(options.get("--out") ?? "out", "Output directory");
  const mode = reportMode(options.get("--report-mode"));
  const base = command === "evaluate" ? "buildmarks-report" : "buildmarks-comparison";
  const htmlPath = join(directory, base + ".html");
  const jsonPath = join(directory, base + (mode === "full" ? "" : "-" + mode) + ".json");
  async function policy(key: string) {
    const path = options.get(key);
    if (!path) return undefined;
    inputs.push(path);
    const value = await readJson(path);
    if (!value || typeof value !== "object") throw new Error("Invalid evaluation policy");
    return value as EvaluationPolicy;
  }
  if (command === "history") return runHistory(input, snapshot, options, await policy("--policy"), projectOptions.projectPolicies);
  const at = options.get("--at");
  const settings = at ? { now: parseInstant(at) } : {};
  const extra: Array<{ path: string; content: string }> = [];
  let html: string;
  let result;
  if (command === "evaluate") {
    const selected = await policy("--policy");
    result = replaySnapshot(snapshot, { ...projectOptions, ...settings, ...(selected ? { policy: selected } : {}) });
    const split = options.has("--split-html");
    html = renderStaticReportHtml(result, [], false, split);
    if (split) extra.push({ path: join(directory, "buildmarks-evidence.html"), content: renderEvidencePage(result) });
    if (demo) extra.push({ path: join(directory, "buildmarks-snapshot.json"), content: JSON.stringify(snapshot, null, 2) + "\n" });
    if (card) extra.push({ path: join(directory, "buildmarks.svg"), content: renderUserSignalCard(result, card) });
    const projectId = options.get("--project");
    if (projectId) {
      const repo = result.evaluations.find(item => item.id === projectId);
      if (!repo?.project) throw new Error("No evaluated project policy for this repository ID");
      extra.push({ path: join(directory, "buildmarks-project.svg"), content: renderProjectPolicyCard(repo, card) });
    }
    result = exportReport(result, mode);
  } else {
    const before = await policy("--before");
    const after = await policy("--after");
    const projects: { beforeProjects?: ProjectPolicySet; afterProjects?: ProjectPolicySet } = {};
    for (const [flag, key] of [["--before-projects", "beforeProjects"], ["--after-projects", "afterProjects"]] as const) {
      const file = options.get(flag);
      if (file) {
        inputs.push(file);
        projects[key] = await readJson(file) as ProjectPolicySet;
      }
    }
    if (!after && !projects.afterProjects) throw new Error(usage);
    result = comparePolicies(snapshot, { ...settings, ...projects, ...(before ? { before } : {}), after: after ?? before ?? defaultPolicy });
    html = renderPolicyComparisonHtml(result);
  }
  const destinations = [htmlPath, jsonPath, ...extra.map(item => item.path)];
  for (const path of inputs) await assertInputNotReplaced(path, destinations);
  if (snapshot.signalVisibility?.reportVisibility === "private-local") console.error(privateLocalPublicCommitWarning);
  await mkdir(directory, { recursive: true });
  await writeTextFilesAsSet([
    ...extra,
    { path: htmlPath, content: html },
    { path: jsonPath, content: JSON.stringify(result, null, mode === "full" ? 2 : 0) + "\n" }
  ]);
  return destinations.join("\n");
}
