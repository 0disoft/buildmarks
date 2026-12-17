import { deliveryOptions, selection } from "../collector/delivery.js";
import { reportMode } from "../evaluation/export.js";
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { isMissingOptionValue } from "./args.js";
import { buildGitHubCollectorPolicyFromCli, numericGitHubOptions, parseCommonGitHubCliOptions } from "./options.js";
import type { RenderCardOptions } from "../renderer/svg.js";

const commands = {
  policy: ["preset", "repo", "snapshot", "project-policies", "out"],
  init: ["username", "out", "no-workflow"],
  plan: ["username", "out", "mode", "token"],
  doctor: ["username", "out", "layout", "theme", "policy", "project-policies", "store", "token", "private-local", "mode"],
  collect: ["username", "out", "token", "private-local"],
  refresh: ["split-html", "resume", "report-mode", "username", "out", "layout", "theme", "policy", "project-policies", "store", "token", "private-local", "mode", "no-history"],
  evaluate: ["split-html", "report-mode", "out", "layout", "theme", "policy", "project-policies", "project", "at", "demo"],
  compare: ["before-projects", "after-projects", "out", "before", "after", "at"],
  history: ["maintenance-card", "since", "verify-store", "project-policies", "out", "previous", "store", "policy"],
  review: ["base", "head", "policy", "fail-on-regression"],
  improve: ["repo", "limit", "target", "goal", "effort", "save", "check", "previous", "out", "policy", "project-policies"],
  simulate: ["repo", "add", "out", "policy", "project-policies", "at"],
  verify: ["detailed", "out", "report", "policy", "project-policies"]
};

type Command = keyof typeof commands;
const switches = new Set(["fail-on-regression", "split-html", "verify-store", "resume", "detailed", "no-workflow", "private-local", "no-history", "demo"]);
const fields = ["include", "budgetMode", "collectionLevel", "maxDetailRequests", "username", "output", "card", "refresh", "history", "historyDirectory",
  "policy", "projectPolicies", "assignments", ...numericGitHubOptions.values()];

function object(value: unknown, allowed: string[]): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      Object.keys(value).some(key => !allowed.includes(key))) {
    throw new Error("Invalid config fields. Credentials must never be stored in buildmarks.config.json.");
  }
  return value as Record<string, unknown>;
}

async function load(path: string, required: boolean) {
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch (error) {
    if (!required && (error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw error;
  }
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    throw new Error("Invalid JSON in Buildmarks configuration");
  }
  const config = object(json, fields);
  if (config.card !== undefined) {
    const card = object(config.card, ["layout", "theme"]);
    if (card.layout !== undefined && !["compact", "detailed"].includes(String(card.layout)) ||
        card.theme !== undefined && !["auto", "light", "dark"].includes(String(card.theme))) {
      throw new Error("Invalid card settings");
    }
    if (Object.values(card).some(value => typeof value !== "string")) throw new Error("Invalid card settings");
  }
  for (const [key, value] of Object.entries(config)) {
    if (key === "card") continue;
    if (key === "history") {
      if (typeof value !== "boolean") throw new Error("history must be a boolean");
    } else if (key === "maxDetailRequests" || [...numericGitHubOptions.values()].some(name => name === key)) {
      if (!Number.isSafeInteger(value)) throw new Error("Collection limits must be integers");
    } else if (typeof value !== "string" || !value.trim()) throw new Error("Invalid setting: " + key);
  }
  return config;
}

export async function resolveCommand(args: readonly string[], useLocalConfig = true) {
  const command = (args[0] === "compare-policies" ? "compare" : args[0]) as Command;
  if (!Object.hasOwn(commands, command)) throw new Error("Unknown command. Run buildmarks --help.");
  const allowed = new Set(["config", ...commands[command]]);
  if (allowed.has("project-policies")) allowed.add("assignments");
  const live = ["refresh", "collect", "doctor", "plan"].includes(command);
  if (live) {
    allowed.add("include");
    allowed.add("budget-mode");
    allowed.add("collection-level");
    allowed.add("max-detail-requests");
  }
  if (live) for (const flag of numericGitHubOptions.keys()) allowed.add(flag.slice(2));
  const flags = new Map<string, string>();
  let positional: string | undefined;
  for (let i = 1; i < args.length; i++) {
    const arg = args[i]!;
    if (!arg.startsWith("-")) {
      if (positional !== undefined || !arg.trim()) throw new Error("Expected one positional argument");
      positional = arg;
      continue;
    }
    const key = arg.slice(2);
    if (!arg.startsWith("--") || !allowed.has(key) || flags.has(key)) {
      throw new Error("Unsupported or duplicate option. Run buildmarks --help.");
    }
    if (switches.has(key)) flags.set(key, "true");
    else {
      const value = args[++i];
      if (isMissingOptionValue(value)) throw new Error("Missing value for " + arg);
      flags.set(key, value!);
    }
  }
  const configPath = resolve(flags.get("config") ?? "buildmarks.config.json");
  const root = dirname(configPath);
  const config = command === "init" || (!useLocalConfig && !flags.has("config")) ? {} : await load(configPath, flags.has("config"));
  const accountCommand = live || command === "init";
  if (accountCommand && positional && flags.has("username")) throw new Error("Specify the username once");
  const username = (accountCommand ? positional : undefined) ?? flags.get("username") ?? (config.username as string | undefined);
  if (username && !/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/.test(username)) {
    throw new Error("Expected a GitHub username");
  }
  let output = flags.has("out") ? resolve(flags.get("out")!) : resolve(root, (config.output as string | undefined) ?? "out/buildmarks");
  if (flags.has("demo")) output = join(output, "demo");
  const store = flags.has("store") ? resolve(flags.get("store")!) :
    config.historyDirectory ? resolve(root, config.historyDirectory as string) : join(output, "history");
  if (flags.has("resume") && flags.has("mode") && flags.get("mode") !== "incremental") throw new Error("Resume requires incremental mode");
  const mode = flags.has("resume") ? "incremental" : command === "collect" ? "full" :
    flags.get("mode") ?? config.refresh ?? (command === "plan" ? "incremental" : "full");
  if (mode !== "full" && mode !== "incremental" && mode !== "force-refresh") throw new Error("Invalid refresh mode");
  const settings = config.card as RenderCardOptions | undefined;
  const layout = flags.get("layout") ?? settings?.layout ?? "compact";
  const theme = flags.get("theme") ?? settings?.theme ?? "auto";
  if (layout !== "compact" && layout !== "detailed") throw new Error("Invalid card layout");
  if (theme !== "auto" && theme !== "light" && theme !== "dark") throw new Error("Invalid card theme");
  const card: RenderCardOptions = { layout, theme };
  const privateLocal = flags.has("private-local");
  const token = flags.get("token")?.trim();
  const limit = flags.get("max-detail-requests");
  if (limit !== undefined && !/^\d+$/.test(limit)) throw new Error("Expected a non-negative detail budget");
  const include = flags.get("include") ?? config.include as string | undefined;
  const selected = selection(include);
  const deep = selected?.some(key => key === "activity" || key === "pulls");
  const budgetMode = flags.get("budget-mode") ?? config.budgetMode ?? "balanced";
  if (budgetMode !== "balanced") throw new Error("Expected --budget-mode balanced");
  const detail = deliveryOptions(flags.get("collection-level") ?? (flags.has("include") ? (deep ? "deep" : "standard") :
    config.collectionLevel ?? (selected ? deep ? "deep" : "standard" : "basic")),
    limit === undefined ? config.maxDetailRequests : Number(limit));
  if (selected && (detail.level === "basic" || deep && detail.level !== "deep")) throw new Error("Include conflicts with collection level");
  if (privateLocal && detail.level !== "basic") throw new Error("Detailed collection is public only");
  if (privateLocal && (!token || !flags.has("out") || mode !== "full")) {
    throw new Error("Private-local collection needs --token, a separate explicit --out and full mode");
  }
  const limits: string[] = [];
  for (const [flag, field] of numericGitHubOptions) {
    const value = flags.get(flag.slice(2)) ?? config[field];
    if (value !== undefined) limits.push(flag, String(value));
  }
  const parsed = parseCommonGitHubCliOptions(privateLocal ? ["--private-local", ...limits] : limits);
  if (!parsed.ok) throw new Error(parsed.message);
  const collector = buildGitHubCollectorPolicyFromCli(parsed.value);
  const files = new Map<string, string>();
  for (const [flag, key] of [["policy", "policy"], ["project-policies", "projectPolicies"], ["assignments", "assignments"]] as const) {
    if (!allowed.has(flag)) continue;
    if (flags.has(flag)) files.set(flag, resolve(flags.get(flag)!));
    else if (config[key]) files.set(flag, resolve(root, config[key] as string));
  }
  if (files.has("assignments") && !files.has("project-policies")) throw new Error("Assignments require --project-policies");
  if (flags.has("previous") && flags.has("store")) throw new Error("Choose --previous or --store");
  if (flags.has("demo") && positional) throw new Error("Choose --demo or a snapshot");
  if (command === "refresh" && flags.has("store") && flags.has("no-history")) throw new Error("Conflicting history options");
  const autoHistory = command === "refresh" && !flags.has("no-history") && (config.history === true || flags.has("store"));
  const snapshot = join(output, "buildmarks-snapshot.json");
  return { command, detail, include, exportMode: reportMode(flags.get("report-mode")), configPath, root, flags, files, username, output, store, mode, card, autoHistory, collector,
    token, privateLocal, snapshot, input: !accountCommand && positional ? resolve(positional) : snapshot } as const;
}

export type CommandSettings = Awaited<ReturnType<typeof resolveCommand>>;
