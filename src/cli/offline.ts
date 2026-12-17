import { runHistory } from "./history.js";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { comparePolicies, parseSnapshot, renderPolicyComparisonHtml, renderStaticReportHtml,
  replaySnapshot, verifyEvaluation, type EvaluationPolicy, type EvaluationReport } from "../index.js";
import { parseInstant } from "../evaluation/replay.js";
import { isMissingOptionValue } from "./args.js";
import { assertInputNotReplaced } from "./input-output.js";
import { isMainModule } from "./main.js";
import { resolveRequiredPath, writeTextFilesAsSet } from "./write-output.js";
import { privateLocalPublicCommitWarning } from "../shared/private-local-warning.js";

const usage = `evaluate <snapshot.json> [--policy file] [--at ISO] [--out directory]
compare-policies <snapshot.json> [--before file] --after file [--at ISO] [--out directory]
history <snapshot.json> (--previous file | --store directory) [--policy file] [--out directory]
verify <snapshot.json> --report file`;

async function readJson(path: string): Promise<unknown> {
  const source = await readFile(path, "utf8");
  try {
    return JSON.parse(source);
  } catch {
    throw new Error("Invalid JSON input");
  }
}

export async function runOffline(args: readonly string[]): Promise<string> {
  const [command, input, ...flags] = args;
  if (!input || isMissingOptionValue(input) || !["evaluate", "compare-policies", "verify", "history"].includes(command ?? "")) {
    throw new Error(usage);
  }
  const allowed = command === "history" ? ["--store", "--previous", "--policy", "--out"] :
    command === "verify" ? ["--report"] :
    command === "evaluate" ? ["--policy", "--out", "--at"] : ["--before", "--after", "--out", "--at"];
  const options = new Map<string, string>();
  for (let i = 0; i < flags.length; i += 2) {
    const key = flags[i]!;
    if (!allowed.includes(key) || options.has(key) || isMissingOptionValue(flags[i + 1])) throw new Error(usage);
    options.set(key, flags[i + 1]!);
  }
  const snapshot = parseSnapshot(await readJson(input));
  if (command === "verify") {
    const path = options.get("--report");
    if (!path) throw new Error(usage);
    const result = verifyEvaluation(snapshot, await readJson(path) as EvaluationReport);
    if (!result.ok) throw new Error("Verification failed: " + result.reason);
    return "Verified snapshot, policy and replayed result.";
  }
  const directory = resolveRequiredPath(options.get("--out") ?? "out", "Output directory");
  const base = command === "evaluate" ? "buildmarks-report" : "buildmarks-comparison";
  const htmlPath = join(directory, base + ".html");
  const jsonPath = join(directory, base + ".json");
  const inputs = [input];
  async function policy(key: string) {
    const path = options.get(key);
    if (!path) return undefined;
    inputs.push(path);
    const value = await readJson(path);
    if (!value || typeof value !== "object") throw new Error("Invalid evaluation policy");
    return value as EvaluationPolicy;
  }
  if (command === "history") return runHistory(input, snapshot, options, await policy("--policy"));
  const at = options.get("--at");
  const settings = at ? { now: parseInstant(at) } : {};
  let html: string;
  let result;
  if (command === "evaluate") {
    const selected = await policy("--policy");
    result = replaySnapshot(snapshot, { ...settings, ...(selected ? { policy: selected } : {}) });
    html = renderStaticReportHtml(result);
  } else {
    const before = await policy("--before");
    const after = await policy("--after");
    if (!after) throw new Error(usage);
    result = comparePolicies(snapshot, { ...settings, ...(before ? { before } : {}), after });
    html = renderPolicyComparisonHtml(result);
  }
  for (const path of inputs) await assertInputNotReplaced(path, [htmlPath, jsonPath]);
  if (snapshot.signalVisibility?.reportVisibility === "private-local") console.error(privateLocalPublicCommitWarning);
  await mkdir(directory, { recursive: true });
  await writeTextFilesAsSet([
    { path: htmlPath, content: html },
    { path: jsonPath, content: JSON.stringify(result, null, 2) + "\n" }
  ]);
  return htmlPath + "\n" + jsonPath;
}

if (isMainModule(import.meta.url)) {
  runOffline(process.argv.slice(2)).then(console.log).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
