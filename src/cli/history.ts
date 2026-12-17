import type { ProjectPolicySet } from "../evaluation/project-policy.js";
import { mkdir, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { digest } from "../evaluation/digest.js";
import { analyzeHistory, updateHistory } from "../evaluation/history.js";
import { parseInstant } from "../evaluation/replay.js";
import type { EvaluationPolicy } from "../evaluation/policy.js";
import { renderHistoryCard } from "../renderer/svg.js";
import { renderHistoryHtml } from "../reporter/history.js";
import { privateLocalPublicCommitWarning } from "../shared/private-local-warning.js";
import { parseSnapshot, type ObservationSnapshot } from "../snapshot/snapshot.js";
import { assertInputNotReplaced } from "./input-output.js";
import { withOutputLocks } from "./output-lock.js";
import { resolveRequiredPath, writeTextFilesAsSet } from "./write-output.js";

async function loadSnapshot(path: string) {
  const raw = await readFile(path, "utf8");
  try {
    return parseSnapshot(JSON.parse(raw));
  } catch {
    throw new Error("Invalid history snapshot. Existing history was preserved.");
  }
}

export async function runHistory(input: string, snapshot: ObservationSnapshot, options: Map<string, string>,
  policy?: EvaluationPolicy, projectPolicies?: ProjectPolicySet): Promise<string> {
  const previous = options.get("--previous");
  const store = options.get("--store");
  if (!!previous === !!store) throw new Error("Choose either --previous or --store");
  if (!snapshot.collectedAt) throw new Error("History requires dated snapshots");
  const time = parseInstant(snapshot.collectedAt).getTime();
  const visibility = snapshot.signalVisibility?.reportVisibility ?? "public-safe";
  if (visibility === "private-local") {
    if (!options.has("--out")) throw new Error("Private-local history requires an explicit --out directory");
    console.error(privateLocalPublicCommitWarning);
  }
  const directory = resolveRequiredPath(options.get("--out") ?? "out", "Output directory");
  const outputs = ["html", "json", "svg"].map(extension => join(directory, "buildmarks-history." + extension));
  const inputs = [input];
  const assignments = options.get("--assignments");
  if (assignments) inputs.push(assignments);
  const projectPath = options.get("--project-policies");
  if (projectPath) inputs.push(projectPath);
  const policyPath = options.get("--policy");
  if (policyPath) inputs.push(policyPath);

  async function publish(snapshots: ObservationSnapshot[], archive?: string) {
    const cachePath = store ? join(root, ".history-cache.json") : undefined;
    let cache: string | undefined;
    if (cachePath) {
      try {
        cache = await readFile(cachePath, "utf8");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    }
    const updated = cachePath ? updateHistory(snapshots, policy, cache, projectPolicies) : undefined;
    const result = updated?.report ?? analyzeHistory(snapshots, policy, projectPolicies);
    const destinations = archive ? [...outputs, archive] : outputs;
    if (cachePath) destinations.push(cachePath);
    for (const path of inputs) await assertInputNotReplaced(path, destinations);
    const contents = [renderHistoryHtml(result), JSON.stringify(result, null, 2) + "\n", renderHistoryCard(result)];
    if (archive) contents.push(JSON.stringify(snapshot, null, 2) + "\n");
    if (updated) contents.push(updated.cache);
    await mkdir(directory, { recursive: true });
    await writeTextFilesAsSet(destinations.map((path, index) => ({ path, content: contents[index]! })));
    return outputs.join("\n");
  }

  if (previous) {
    inputs.push(previous);
    const baseline = await loadSnapshot(previous);
    if (!baseline.collectedAt || parseInstant(baseline.collectedAt).getTime() >= time) {
      throw new Error("The previous snapshot must be older");
    }
    return publish([baseline, snapshot]);
  }

  const account = digest(snapshot.username.trim().toLowerCase()).slice(7);
  const root = join(resolveRequiredPath(store!, "History directory"), visibility, account);
  await mkdir(root, { recursive: true, mode: 0o700 });
  return withOutputLocks([join(root, "history")], {}, async () => {
    const snapshots: ObservationSnapshot[] = [];
    let latest = -Infinity;
    for (const entry of await readdir(root, { withFileTypes: true })) {
      if (!/^-?\d+\.snapshot\.json$/.test(entry.name)) continue;
      if (!entry.isFile()) throw new Error("Unexpected history entry");
      const path = join(root, entry.name);
      const saved = await loadSnapshot(path);
      if (!saved.collectedAt || parseInstant(saved.collectedAt).getTime() + ".snapshot.json" !== entry.name) {
        throw new Error("History timestamp mismatch");
      }
      latest = Math.max(latest, Date.parse(saved.collectedAt));
      inputs.push(path);
      snapshots.push(saved);
    }
    if (time < latest) throw new Error("History is append-only. Supply the newest snapshot.");
    if (time === latest) {
      const existing = snapshots.find(item => Date.parse(item.collectedAt!) === time);
      if (digest(existing) !== digest(snapshot)) throw new Error("A different snapshot already exists at this time");
      return publish(snapshots);
    }
    return publish([...snapshots, snapshot], join(root, time + ".snapshot.json"));
  });
}
