import { appendFile, readFile } from "node:fs/promises";
import { join } from "node:path";
import { runCollection } from "./buildmarks.js";
import { resolveCommand } from "./config.js";
import { checkDestinations, readPolicies } from "./setup.js";
import { assertInputNotReplaced } from "./input-output.js";
import { renderGitHubCardFile } from "./render-github-card.js";
import { reviewCommits, reviewSummary } from "./review.js";
import { isMainModule } from "./main.js";
import type { GitHubCollectorFetch } from "../index.js";

type Environment = Record<string, string | undefined>;

export async function actionSettings(env: Environment) {
  const args = ["refresh", "--out", env.BUILDMARKS_REPORT_OUTPUT || "assets/buildmarks-report"];
  const aliases = { "card-layout": "layout", "refresh-mode": "mode" };
  for (const name of ["username", "config", "policy", "project-policies", "collection-level", "max-detail-requests",
    "report-mode", "token", "max-repositories-scanned", "max-repositories-scored", "activity-window-days",
    "max-api-requests", "card-layout", "refresh-mode"]) {
    const value = env["BUILDMARKS_" + name.toUpperCase().replaceAll("-", "_")];
    if (value?.trim()) args.push("--" + (aliases[name as keyof typeof aliases] ?? name), value.trim());
  }
  if (env.BUILDMARKS_PRIVATE_LOCAL === "true") args.push("--private-local");
  const history = env.BUILDMARKS_HISTORY;
  if (history && history !== "true" && history !== "false") throw new Error("Invalid history input");
  if (history === "false") args.push("--no-history");
  const settings = await resolveCommand(args, false);
  return { ...settings, autoHistory: history === "true" || settings.autoHistory };
}

export async function runAction(env: Environment, fetcher?: GitHubCollectorFetch) {
  const base = env.BUILDMARKS_BASE;
  const head = env.BUILDMARKS_HEAD;
  let card = false;
  let report = false;
  let history = false;
  let coverage = 0;
  let regressions = 0;
  let summary = "";
  let changed = false;
  if (base || head) {
    if (!base || !head) throw new Error("Review requires both base and head");
    if (env.BUILDMARKS_FAIL_ON_REGRESSION && !["true", "false"].includes(env.BUILDMARKS_FAIL_ON_REGRESSION)) {
      throw new Error("Invalid fail-on-regression input");
    }
    const result = reviewCommits(base, head);
    summary = reviewSummary(result);
    changed = result.changed;
    regressions = result.regressions.length;
    coverage = result.coverage;
  } else {
    const settings = await actionSettings(env);
    const svg = env.BUILDMARKS_OUTPUT || "assets/buildmarks.svg";
    if (!settings.username) throw new Error("Missing username");
    for (const input of [settings.configPath, ...settings.files.values()]) await assertInputNotReplaced(input, [svg]);
    if (env.BUILDMARKS_GENERATE_REPORT === "false") {
      if (settings.autoHistory || settings.mode !== "full") throw new Error("History and incremental mode require reports");
      const { policy } = await readPolicies(settings);
      const result = await renderGitHubCardFile(settings.username, svg, {
        ...settings.card, policy: settings.collector, privateLocal: settings.privateLocal,
        ...(settings.token ? { token: settings.token } : {}), ...(fetcher ? { fetcher } : {}),
        ...(policy ? { evaluationPolicy: policy } : {})
      });
      if (!result.ok) throw new Error(result.error);
      card = !!result.cardChanged;
      coverage = result.coverage ?? 0;
    } else {
      await checkDestinations(settings, svg);
      const historyPath = join(settings.output, "buildmarks-history.json");
      const old = settings.autoHistory ? await readFile(historyPath, "utf8").catch(error => {
        if (error.code !== "ENOENT") throw error;
        return "";
      }) : "";
      const { result } = await runCollection(settings, fetcher, svg, false);
      card = !!result?.cardChanged;
      report = !!result?.reportChanged;
      coverage = result?.coverage ?? 0;
      if (settings.autoHistory) {
        const current = await readFile(historyPath, "utf8");
        history = old !== current;
        regressions = JSON.parse(current).intervals.at(-1)?.regressed ?? 0;
      }
    }
    changed = card || report || history;
    summary = "## Buildmarks\n\nCoverage " + Math.round(coverage * 100) + "% · Regressions " + regressions + "\n";
  }
  const outputs = { changed, regressions, coverage, "card-changed": card, "report-changed": report, "history-changed": history };
  if (env.GITHUB_OUTPUT) await appendFile(env.GITHUB_OUTPUT, Object.entries(outputs).map(([k,v]) => k + "=" + v + "\n").join(""));
  if (env.GITHUB_STEP_SUMMARY) await appendFile(env.GITHUB_STEP_SUMMARY, summary);
  if (base && regressions && env.BUILDMARKS_FAIL_ON_REGRESSION === "true") throw new Error("Observed project regressions");
  return outputs;
}

if (isMainModule(import.meta.url)) {
  runAction(process.env).catch(error => {
    console.error("Buildmarks failed", error.message.replaceAll(process.env.BUILDMARKS_TOKEN || "\0", "[redacted]"));
    process.exitCode = 1;
  });
}
