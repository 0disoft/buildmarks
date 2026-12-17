import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { defaultProjectPolicies, officialProjectPolicies, type ProjectPolicySet } from "../evaluation/project-policy.js";
import { digest } from "../evaluation/digest.js";
import { parseSnapshot } from "../snapshot/snapshot.js";
import { replaySnapshot } from "../evaluation/replay.js";
import { resolveCommand } from "./config.js";
import { readJson, readProjectSet } from "./offline-command.js";

export async function runPolicy(args: readonly string[]) {
  const [command, ...flags] = args;
  if (command === "list" && !flags.length) return JSON.stringify(officialProjectPolicies, null, 2);
  if (command === "diff" && flags.length === 2) {
    const [before, after] = await Promise.all([readProjectSet(flags[0]!), readProjectSet(flags[1]!)]);
    const changes = [];
    for (const field of ["policies", "byKind", "byRepository", "ignoreMissingRepositories"] as const) {
      if (digest(before[field] ?? null) !== digest(after[field] ?? null)) {
        changes.push({ field, before: before[field] ?? null, after: after[field] ?? null });
      }
    }
    return JSON.stringify({ before: digest(before), after: digest(after), changes }, null, 2);
  }
  if (!command || !["init", "validate", "explain"].includes(command)) throw new Error("Expected policy list, init, validate, explain or diff old.json new.json");
  const settings = await resolveCommand(["policy", ...flags]);
  const path = settings.files.get("project-policies") ?? join(settings.root, "buildmarks.project-policies.json");
  if (command === "init") {
    const preset = officialProjectPolicies.find(item => item.id === settings.flags.get("preset"));
    if (!preset) throw new Error("Choose --preset from buildmarks policy list");
    const id = "custom-" + preset.id;
    const kind = preset.id === "web-application" ? "application" : preset.id === "developer-tool" ? "general" : preset.id;
    const set = { ...defaultProjectPolicies, policies: [{ ...preset, id }], byKind: { [kind]: id } };
    await writeFile(path, JSON.stringify(set, null, 2) + "\n", { flag: "wx" });
    return path;
  }
  let set: ProjectPolicySet;
  try {
    set = await readProjectSet(path, settings.files.get("assignments"));
  } catch (error) {
    if (command !== "explain" || settings.files.has("project-policies") || (error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    set = defaultProjectPolicies;
  }
  const snapshotFile = settings.flags.get("snapshot");
  if (command === "validate" && !snapshotFile) return "Valid project policies. Repository IDs require --snapshot.";
  const snapshot = parseSnapshot(await readJson(snapshotFile ?? settings.snapshot));
  const report = replaySnapshot(snapshot, { projectPolicies: set });
  if (command === "validate") return "Valid project policies and repository assignments.";
  const repo = report.evaluations.find(item => item.id === settings.flags.get("repo"));
  if (!repo) throw new Error("Supply --repo with an evaluated repository ID");
  return JSON.stringify({ repositoryId: repo.id, kind: repo.repositoryKind.kind, project: repo.project }, null, 2);
}
