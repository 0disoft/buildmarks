import { renderStaticReportHtml, renderEvidencePage } from "../reporter/static-report.js";
import { exportReport, reportMode, type ReportMode } from "../evaluation/export.js";
import { refreshGitHub } from "../collector/refresh.js";
import { profileFromSnapshot } from "../snapshot/snapshot.js";
import { withOutputLocks } from "./output-lock.js";
import { throwIfCancelled } from "../shared/cancellation";
import { resolveFileSystem, type RenderFileOptions } from "./file-system";
import { dirname, join } from "node:path";
import { resolveRequiredPath, tryWriteTextFilesAsSet, writeTextFilesAsSet } from "./write-output";
import { assertSufficientEvidence } from "./collection-outcome";
import {
  evaluateSnapshot,
  renderFallbackCard,
  renderUserSignalCard,
  type CollectPublicGitHubProfileOptions,
  type EvaluationPolicy, type ProjectPolicySet, type RenderCardOptions
} from "../index.js";

import { collectGitHubRenderInput, fallbackReportOutputs, githubRefreshFailureMessage, recoverGitHubOutput } from "./github-render-runtime.js";

export interface RenderGitHubArtifactsOptions extends CollectPublicGitHubProfileOptions, RenderFileOptions, RenderCardOptions {
  privateLocal?: boolean;
  saveSnapshot?: boolean;
  splitHtml?: boolean;
  historyLink?: boolean;
  exportMode?: ReportMode;
  evaluationPolicy?: EvaluationPolicy;
  projectPolicies?: ProjectPolicySet;
  refreshMode?: "full" | "incremental" | "force-refresh";
}

export interface RenderGitHubArtifactsResult {
  ok: boolean;
  username: string;
  svgPath: string;
  reportDirectory: string;
  htmlPath: string;
  jsonPath: string;
  fallback: boolean;
  cardChanged?: boolean;
  reportChanged?: boolean;
  coverage?: number;
  stats?: Awaited<ReturnType<typeof refreshGitHub>>["stats"];
  preservedExisting?: boolean;
  error?: string;
}

export async function renderGitHubArtifacts(
  username: string,
  svgOutputPath: string,
  reportOutputDirectory: string,
  options: RenderGitHubArtifactsOptions = {}
): Promise<RenderGitHubArtifactsResult> {
  throwIfCancelled(options.signal);
  const fs = resolveFileSystem(options.fileSystem);
  const normalizedUsername = resolveRequiredGitHubUsername(username);
  const resolvedSvgPath = resolveRequiredPath(svgOutputPath, "Output SVG path");
  const resolvedReportDirectory = resolveRequiredPath(reportOutputDirectory, "Output report directory");
  const htmlPath = join(resolvedReportDirectory, "buildmarks-report.html");
  const mode = reportMode(options.exportMode);
  const jsonPath = join(resolvedReportDirectory, mode === "full" ? "buildmarks-report.json" : "buildmarks-report-" + mode + ".json");

  throwIfCancelled(options.signal);
  await fs.mkdir(dirname(resolvedSvgPath), { recursive: true });
  throwIfCancelled(options.signal);
  await fs.mkdir(resolvedReportDirectory, { recursive: true });

  const incremental = options.refreshMode === "incremental" || options.refreshMode === "force-refresh";
  if (incremental && options.privateLocal) throw new Error("Private-local collection requires full mode");
  const cachePath = join(resolvedReportDirectory, ".buildmarks-cache.json");
  const snapshotPath = join(resolvedReportDirectory, "buildmarks-snapshot.json");
  const paths = [resolvedSvgPath, htmlPath, jsonPath];
  const evidencePath = join(resolvedReportDirectory, "buildmarks-evidence.html");
  if (options.splitHtml) paths.push(evidencePath);
  if (incremental) paths.push(cachePath);
  if (incremental || options.saveSnapshot) paths.push(snapshotPath);
  const destinations = { svgPath: resolvedSvgPath, reportDirectory: resolvedReportDirectory, htmlPath, jsonPath };
  return withOutputLocks(paths, options, async lockedOptions => {
    try {
      let report;
      let stats;
      const extra: Array<{ path: string; content: string }> = [];
      if (incremental) {
        const forceRefresh = options.refreshMode === "force-refresh";
        let cache = "";
        if (!forceRefresh) {
          try {
            cache = await fs.readFile(cachePath, "utf8", options.signal);
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
          }
        }
        const result = await refreshGitHub({ ...lockedOptions, username: normalizedUsername, cache, forceRefresh });
        report = result.report;
        stats = result.stats;
        const profile = profileFromSnapshot(result.snapshot);
        if (result.repositoryCollectionFailures) profile.repositoryCollectionFailures = result.repositoryCollectionFailures;
        assertSufficientEvidence(profile, report.profile);
        extra.push({ path: cachePath, content: result.cache },
          { path: snapshotPath, content: JSON.stringify(result.snapshot, null, 2) + "\n" });
      } else {
        const { profile, snapshot, scoringOptions } = await collectGitHubRenderInput(normalizedUsername, lockedOptions);
        report = evaluateSnapshot(snapshot, {
          ...scoringOptions,
          ...(options.evaluationPolicy ? { policy: options.evaluationPolicy } : {}),
          ...(options.projectPolicies ? { projectPolicies: options.projectPolicies } : {})
        });
        if (options.saveSnapshot) extra.push({ path: snapshotPath, content: JSON.stringify(snapshot, null, 2) + "\n" });
        assertSufficientEvidence(profile, report.profile);
      }
      if (options.splitHtml) extra.push({ path: evidencePath, content: renderEvidencePage(report) });
      const svg = renderUserSignalCard(report, lockedOptions);
      const exported = exportReport(report, mode);
      const oldCard = await previousText(resolvedSvgPath, fs);
      const cardChanged = !sameCard(oldCard, svg);
      const html = renderStaticReportHtml(report, [], options.historyLink, options.splitHtml);
      let reportChanged = semanticReport(await previousText(jsonPath, fs)) !== semanticReport(JSON.stringify(exported));
      if (!reportChanged) {
        try {
          const previousHtml = await previousText(htmlPath, fs);
          reportChanged = !previousHtml ||
            ['href="buildmarks-history.html"', 'href="buildmarks-evidence.html#check'].some(
              link => previousHtml.includes(link) !== html.includes(link)
            );
          if (options.splitHtml) await fs.access(evidencePath);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
          reportChanged = true;
        }
      }
      await writeTextFilesAsSet([
        ...extra,
        ...(cardChanged ? [{ path: resolvedSvgPath, content: svg }] : []),
        { path: htmlPath, content: html },
        { path: jsonPath, content: `${JSON.stringify(exported, null, mode === "full" ? 2 : 0)}\n` }
      ], undefined, lockedOptions);
      return { ok: true, cardChanged, reportChanged, coverage: report.profile.assessment.coverage.ratio, username: report.profile.username, ...destinations, ...(stats ? { stats } : {}), fallback: false };
    } catch (error) {
      const failure = await recoverGitHubOutput(error, {
        paths,
        unknownErrorMessage: "unknown GitHub artifact render failure",
        fallbackLabel: "Fallback artifact",
        writeFallback: (message, recoveryOptions) => tryWriteTextFilesAsSet([
          { path: resolvedSvgPath, content: renderFallbackCard(githubRefreshFailureMessage, lockedOptions) },
          ...fallbackReportOutputs(normalizedUsername, message, htmlPath, jsonPath)
        ], recoveryOptions)
      }, lockedOptions);
      return { ok: false, username: normalizedUsername, ...destinations, ...failure };
    }
  });
}

export async function previousText(path: string, fs: ReturnType<typeof resolveFileSystem>) {
  try {
    return await fs.readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return "";
  }
}

export function sameCard(previous: string, next: string) {
  const normalize = (svg: string) => svg.replace(/(Generated | · )\d{4}-\d{2}-\d{2}(?= · |<)/g, "$1");
  return normalize(previous) === normalize(next);
}

function semanticReport(raw: string) {
  try {
    const value = JSON.parse(raw);
    return JSON.stringify(value, (key, item) => {
      if (["generatedAt", "snapshotId", "observedAt", "observedTimes", "lastSuccessAt", "reproduction",
        "sourceRecord", "evidenceIds", "highlightIds", "cacheHits", "requests"].includes(key)) return undefined;
      if (key === "id" && typeof item === "string" && item.startsWith("[")) return undefined;
      return item;
    });
  } catch {
    return "";
  }
}

function resolveRequiredGitHubUsername(username: string): string {
  const normalizedUsername = username.trim();
  if (normalizedUsername === "") {
    throw new Error("GitHub username is required.");
  }
  return normalizedUsername;
}
