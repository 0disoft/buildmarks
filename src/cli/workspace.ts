import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { collectWorkspaceOwner, GitHubCollectorError, type GitHubCollectorFetch } from "../collector/github-client.js";
import { copyGitHubCollectorPolicy, defaultGitHubCollectorPolicy } from "../collector/policy.js";
import { digest } from "../evaluation/digest.js";
import { analyzeWorkspace, type WorkspaceSource } from "../evaluation/workspace.js";
import { parseSnapshot, snapshotFromCollected, type ObservationSnapshot } from "../snapshot/snapshot.js";
import { workspaceExports } from "../reporter/workspace.js";
import { withOutputLocks } from "./output-lock.js";
import { writeTextFilesAsSet } from "./write-output.js";
import { assertInputNotReplaced } from "./input-output.js";
import { readJson, readProjectSet } from "./offline-command.js";
import { isMissingOptionValue } from "./args.js";

const ownerPattern = /^[a-z0-9][a-z0-9-]{0,38}$/i;
const repoPattern = /^[a-z0-9][a-z0-9-]{0,38}\/(?!\.{1,2}$)[a-z0-9_.-]{1,100}$/i;

function parseWorkspace(raw: unknown) {
  const config = raw as Record<string, unknown>;
  if (!config || typeof config.name !== "string" || !config.name.trim() || Object.keys(config).some(key =>
    !["name","accounts","organizations","repositories","exclude","accountBudget","totalBudget","projectPolicies"].includes(key))) {
    throw new Error("Invalid workspace configuration");
  }
  function list(key: string, pattern: RegExp) {
    const items = config[key] === undefined ? [] : config[key];
    if (!Array.isArray(items) || items.some(item => typeof item !== "string" || !pattern.test(item))) {
      throw new Error("Invalid workspace " + key);
    }
    return new Set<string>(items.map(item => item.toLowerCase()));
  }
  const accounts = list("accounts", ownerPattern);
  const organizations = list("organizations", ownerPattern);
  const excluded = list("exclude", repoPattern);
  const explicit = [...list("repositories", repoPattern)].filter(path => !excluded.has(path));
  const owners = new Set([...accounts, ...organizations, ...explicit.map(path => path.split("/")[0]!)]);
  if (!owners.size || [...accounts].some(owner => organizations.has(owner))) throw new Error("Choose distinct workspace owners");
  function budget(key: string, fallback: number, max: number) {
    const value = config[key] === undefined ? fallback : config[key];
    if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > max) throw new Error("Invalid " + key);
    return value;
  }
  if (config.projectPolicies !== undefined && (typeof config.projectPolicies !== "string" || !config.projectPolicies.trim())) {
    throw new Error("Invalid project policy path");
  }
  return { name: config.name, owners, accounts, organizations, excluded, explicit, projectPolicies: config.projectPolicies,
    accountBudget: budget("accountBudget", 160, 600), totalBudget: budget("totalBudget", 600, 60000) };
}

interface Run {
  at: string;
  sources: WorkspaceSource[];
  ids: string[];
}
const schemaVersion = "buildmarks-workspace/v1";
async function loadHistory(path: string, name: string): Promise<Run[]> {
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const { checksum, ...data } = JSON.parse(raw);
  if (data.schemaVersion !== schemaVersion || data.name !== name || !Array.isArray(data.runs) || digest(data) !== checksum) {
    throw new Error("Invalid or unrelated workspace history");
  }
  return data.runs;
}

export async function runWorkspace(args: readonly string[], fetcher: GitHubCollectorFetch = globalThis.fetch) {
  const [command, ...flags] = args;
  if (!command || !["init","refresh","report"].includes(command)) throw new Error("Expected workspace init, refresh or report");
  const options = new Map<string, string>();
  for (let i = 0; i < flags.length; i += 2) {
    const key = flags[i]!;
    if (!(key === "--config" || key === "--out" && command !== "init" || key === "--token" && command === "refresh") ||
        options.has(key) || isMissingOptionValue(flags[i+1])) throw new Error("Invalid workspace option");
    options.set(key, flags[i+1]!);
  }
  const path = resolve(options.get("--config") ?? "buildmarks.workspace.json");
  if (command === "init") {
    const sample = { name: "Development", accounts: [], organizations: [], repositories: [], exclude: [],
      accountBudget: 160, totalBudget: 600 };
    await writeFile(path, JSON.stringify(sample, null, 2) + "\n", { flag: "wx" });
    return path;
  }
  const config = parseWorkspace(await readJson(path));
  const policyPath = config.projectPolicies && resolve(dirname(path), config.projectPolicies);
  const policies = policyPath ? await readProjectSet(policyPath) : undefined;
  const root = resolve(options.get("--out") ?? join(dirname(path), "out/workspace"));
  const manifest = join(root, "workspace.json");
  const snapshotPath = (hash: string) => {
    if (!/^sha256:[a-f0-9]{64}$/.test(hash)) throw new Error("Invalid snapshot reference");
    return join(root, "snapshots", hash.slice(7) + ".json");
  };
  await mkdir(root, { recursive: true });
  return withOutputLocks([join(root, "workspace-run")], {}, async () => {
    const runs = await loadHistory(manifest, config.name);
    const snapshots: ObservationSnapshot[] = [];
    const files: { path: string; content: string }[] = [];
    const json = (value: unknown) => JSON.stringify(value, null, 2) + "\n";
    if (command === "refresh") {
      const now = new Date();
      const seen = new Set<string>();
      const sources: WorkspaceSource[] = [];
      const diagnostics = new Set<string>();
      function recordFailure(owner: string, code: string, status?: number) {
        diagnostics.add(owner + " · " + code + (status === undefined ? "" : " (HTTP " + status + ")"));
      }
      let remaining = config.totalBudget;
      for (const owner of config.owners) {
        const source: WorkspaceSource = { owner, requests: 0, failures: 0, status: "budget" };
        sources.push(source);
        if (remaining === 0) continue;
        const policy = copyGitHubCollectorPolicy(defaultGitHubCollectorPolicy);
        const cap = Math.min(remaining, config.accountBudget);
        policy.limits.maxApiRequestsPerProfile = cap;
        policy.limits.maxRepositoriesScannedPerProfile = 100;
        const token = options.get("--token");
        const names = config.explicit.filter(path => path.startsWith(owner + "/")).map(path => path.split("/")[1]!);
        const type = config.organizations.has(owner) ? "organization" : config.accounts.has(owner) ? "user" : "explicit";
        try {
          const { profile, missing, lookupFailures } = await collectWorkspaceOwner(owner, { now, policy, ...(token ? { token } : {}),
            fetcher: (url, init) => {
              if (!remaining || source.requests >= cap) throw new GitHubCollectorError("github_request_budget_exhausted", "Workspace budget exhausted");
              remaining--;
              source.requests++;
              return fetcher(url, init);
            } }, type, names, config.excluded, seen);
          const snapshot = snapshotFromCollected(profile);
          source.failures = missing + (profile.repositoryCollectionFailureCount ?? 0);
          const failures = [...lookupFailures, ...(profile.repositoryCollectionFailures ?? [])];
          for (const failure of failures) recordFailure(owner, failure.code, failure.status);
          if (source.failures > 0 && snapshot.repositories.length === 0) {
            source.status = failures.some(failure => failure.code === "github_request_budget_exhausted") ? "budget" : "failed";
            continue;
          }
          source.status = source.failures ? "partial" : "ok";
          source.hash = digest(snapshot);
          for (const repo of snapshot.repositories) seen.add(repo.id.slice(7));
          snapshots.push(snapshot);
          files.push({ path: snapshotPath(source.hash), content: json(snapshot) });
        } catch (error) {
          const failure = error instanceof GitHubCollectorError ? error : undefined;
          source.failures++;
          source.status = failure?.code === "github_request_budget_exhausted" ? "budget" : "failed";
          recordFailure(owner, failure?.code ?? "workspace_collection_failed", failure?.status);
        }
      }
      if (!snapshots.length) {
        const reason = diagnostics.size ? " " + [...diagnostics].join(", ") : "";
        throw new Error("No workspace source collected. Existing reports preserved." + reason);
      }
      for (const detail of diagnostics) console.error("Workspace collection:", detail);
      runs.push({ at: now.toISOString(), sources, ids: [] });
    } else {
      if (!runs.length) throw new Error("Refresh the workspace first");
      for (const source of runs.at(-1)!.sources) {
        if (!source.hash) continue;
        const snapshot = parseSnapshot(await readJson(snapshotPath(source.hash)));
        if (digest(snapshot) !== source.hash || snapshot.username.toLowerCase() !== source.owner) throw new Error("Workspace snapshot mismatch");
        snapshots.push(snapshot);
      }
    }
    const latest = runs.at(-1)!;
    const { accounts, summary } = analyzeWorkspace(config.name, snapshots, latest.sources, runs.at(-2)?.ids, policies);
    if (command === "refresh") {
      latest.ids = summary.projects.map(repo => repo.id);
      const data = { schemaVersion, name: config.name, runs };
      files.push({ path: manifest, content: json({ ...data, checksum: digest(data) }) });
    }
    for (const account of accounts) {
      files.push({ path: join(root, "accounts", account.reproduction.snapshotHash.slice(7) + ".json"), content: json(account) });
    }
    const exports = workspaceExports(summary);
    for (const [extension, content] of Object.entries(exports)) files.push({ path: join(root, "workspace-report." + extension), content });
    for (const input of [path, policyPath]) if (input) await assertInputNotReplaced(input, files.map(file => file.path));
    await mkdir(join(root, "accounts"), { recursive: true });
    await mkdir(join(root, "snapshots"), { recursive: true });
    await writeTextFilesAsSet(files);
    return join(root, "workspace-report.html");
  });
}
