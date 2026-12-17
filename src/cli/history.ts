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

interface IndexEntry {
  time: number;
  id: string;
  hash: string;
}

async function readIndex(path: string, scope: string) {
  try {
    const { data, checksum } = JSON.parse(await readFile(path, "utf8"));
    if (data.scope === scope && checksum === digest(data) && Array.isArray(data.entries)) {
      return new Map<number, IndexEntry>(data.entries.map((entry: IndexEntry) => [entry.time, entry]));
    }
  } catch (error) {
    if (!(error instanceof SyntaxError) && !(error instanceof TypeError) &&
        (error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  return new Map<number, IndexEntry>();
}

export async function runHistory(input: string, snapshot: ObservationSnapshot, options: Map<string, string>,
  policy?: EvaluationPolicy, projectPolicies?: ProjectPolicySet): Promise<string> {
  const previous = options.get("--previous");
  const store = options.get("--store");
  if (!!previous === !!store) throw new Error("Choose either --previous or --store");
  if (!snapshot.collectedAt) throw new Error("History requires dated snapshots");
  const time = parseInstant(snapshot.collectedAt).getTime();
  const card = options.get("--maintenance-card");
  if (card !== undefined && card !== "7d" && card !== "30d") throw new Error("Use --maintenance-card 7d or 30d");
  const since = options.get("--since");
  const verify = options.has("--verify-store");
  if (previous && (since !== undefined || verify)) throw new Error("--since and --verify-store require --store");
  if (since !== undefined && !/^[1-9]\d{0,7}d$/.test(since)) throw new Error("Use a positive duration such as --since 90d");
  const cutoff = since ? time - Number(since.slice(0, -1)) * 86400000 : -Infinity;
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

  async function publish(snapshots: ObservationSnapshot[], entries?: IndexEntry[], archive?: string) {
    const cachePath = store ? join(root, ".history-cache.json") : undefined;
    let cache: string | undefined;
    if (cachePath && !verify) {
      try {
        cache = await readFile(cachePath, "utf8");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    }
    const updated = cachePath ? updateHistory(snapshots, policy, cache, projectPolicies) : undefined;
    const result = updated?.report ?? analyzeHistory(snapshots, policy, projectPolicies);
    const destinations = archive ? [...outputs, archive] : outputs;
    if (cachePath) destinations.push(cachePath, indexPath);
    for (const path of inputs) await assertInputNotReplaced(path, destinations);
    const contents = [renderHistoryHtml(result), JSON.stringify(result, null, 2) + "\n", renderHistoryCard(result, card ? { maintenanceDays: card === "7d" ? 7 : 30 } : {})];
    if (archive) contents.push(JSON.stringify(snapshot, null, 2) + "\n");
    if (updated) {
      const data = { scope, entries };
      contents.push(updated.cache, JSON.stringify({ data, checksum: digest(data) }));
    }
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
  const indexPath = join(root, ".history-index.json");
  const scope = digest({ format: 1, account, visibility });
  await mkdir(root, { recursive: true, mode: 0o700 });
  return withOutputLocks([join(root, "history")], {}, async () => {
    const index = await readIndex(indexPath, scope);
    const snapshots: ObservationSnapshot[] = [];
    const entries: IndexEntry[] = [];
    const ids = new Set<string>();
    const files = (await readdir(root, { withFileTypes: true }))
      .filter(entry => /^-?\d+\.snapshot\.json$/.test(entry.name))
      .map(entry => {
        const epoch = Number.parseInt(entry.name, 10);
        if (!entry.isFile() || !Number.isFinite(new Date(epoch).getTime()) ||
            epoch + ".snapshot.json" !== entry.name) throw new Error("Unexpected history entry");
        return { path: join(root, entry.name), epoch };
      }).sort((a, b) => a.epoch - b.epoch);
    const latest = files.at(-1)?.epoch ?? -Infinity;
    const timestamps = new Set(files.map(file => file.epoch));
    if ([...index.keys()].some(epoch => !timestamps.has(epoch))) {
      throw new Error("Missing indexed history snapshot");
    }
    for (const { path, epoch } of files) {
      const cached = index.get(epoch);
      let record = cached;
      if (verify || !record || epoch >= cutoff) {
        const saved = await loadSnapshot(path);
        if (!saved.collectedAt || parseInstant(saved.collectedAt).getTime() !== epoch) {
          throw new Error("History timestamp mismatch");
        }
        if (digest(saved.username.trim().toLowerCase()).slice(7) !== account ||
            (saved.signalVisibility?.reportVisibility ?? "public-safe") !== visibility) {
          throw new Error("History requires the same account and visibility");
        }
        record = { time: epoch, id: saved.snapshotId, hash: digest(saved) };
        if (cached && cached.hash !== record.hash) throw new Error("History snapshot hash mismatch");
        if (epoch >= cutoff) snapshots.push(saved);
      }
      if (ids.has(record.id)) throw new Error("Duplicate snapshot ID");
      ids.add(record.id);
      entries.push(record);
    }
    if (time < latest) throw new Error("History is append-only. Supply the newest snapshot.");
    if (time === latest) {
      if (entries.at(-1)!.hash !== digest(snapshot)) throw new Error("A different snapshot already exists at this time");
      return publish(snapshots, entries);
    }
    if (ids.has(snapshot.snapshotId)) throw new Error("Duplicate snapshot ID");
    entries.push({ time, id: snapshot.snapshotId, hash: digest(snapshot) });
    return publish([...snapshots, snapshot], entries, join(root, time + ".snapshot.json"));
  });
}
