import { execFileSync } from "node:child_process";
import { collectTreePathSignals, summarizeCodebaseShape, type GitHubTreeEntry } from "../collector/repository-tree-signals.js";
import { scoreRepository } from "../scoring/score-repo.js";
import { signalDimensions, type RepositoryInput, type RepositoryObservationKey } from "../shared/types.js";
import { compilePolicy, defaultPolicy } from "../evaluation/policy.js";
import { fields } from "../snapshot/profile-adapter.js";
import type { CriterionReuse } from "../scoring/assessment.js";

function readTree(ref: string): GitHubTreeEntry[] {
  if (!/^[a-f0-9]{40}$|^[a-f0-9]{64}$/i.test(ref)) throw new Error("Expected a full commit SHA");
  const output = execFileSync("git", ["ls-tree", "-rlz", "--full-tree", ref], {
    encoding: "utf8", maxBuffer: 64 * 1024 * 1024, windowsHide: true
  });
  const files: GitHubTreeEntry[] = [];
  for (const entry of output.split("\0")) {
    if (!entry) continue;
    const match = /^100(?:644|755) blob [a-f0-9]+ +([0-9]+)\t([\s\S]+)$/.exec(entry);
    if (match) files.push({ type: "blob", path: match[2]!, size: Number(match[1]) });
  }
  return files;
}

function treeInput(files: GitHubTreeEntry[]): RepositoryInput {
  return {
    owner: "local", name: "project", isArchived: false, isFork: false, stars: 0, forks: 0,
    createdAt: null, pushedAt: null, hasUsageGuide: false, hasReleases: false,
    unavailableObservations: ["usageGuide", "releases", "createdAt", "pushedAt"],
    issueResponseCount: 0, pullRequestReviewCount: 0, externalContributorCount: 0,
    ...collectTreePathSignals(files), codebaseShape: summarizeCodebaseShape(files)
  };
}

export function compareTrees(base: GitHubTreeEntry[], head: GitHubTreeEntry[], policy = defaultPolicy, now = new Date()) {
  const settings = { ...compilePolicy(policy), now };
  const left = treeInput(base);
  const right = treeInput(head);
  const before = scoreRepository(left, settings);
  // Hold applicability constant even if a manifest addition changes kind detection.
  right.repositoryKind = before.repositoryKind.kind;
  const changed = new Set<RepositoryObservationKey>();
  for (const [key, field] of Object.entries(fields)) {
    if (JSON.stringify(left[field]) !== JSON.stringify(right[field])) changed.add(key as RepositoryObservationKey);
  }
  const reuse: CriterionReuse = { changed, outcomes: {}, previous: {}, reused: 0, reusedDimensions: new Set() };
  for (const key of signalDimensions) {
    const area = before.dimensions[key].assessment;
    reuse.previous[key] = area;
    for (const check of area.criteria) reuse.outcomes[check.criterionId] = check.observed;
  }
  const after = scoreRepository(right, settings, reuse);
  const improvements: string[] = [];
  const regressions: string[] = [];
  const unavailable: string[] = [];
  const dimensions = signalDimensions.map(key => {
    const area = after.dimensions[key].assessment;
    for (const item of area.criteria) {
      const prior = reuse.outcomes[item.criterionId];
      if (item.applicability === "not-applicable") continue;
      if (prior === null || item.observed === null) unavailable.push(item.criterionId);
      else if (prior !== item.observed) (item.observed ? improvements : regressions).push(item.criterionId);
    }
    return { key, before: before.dimensions[key].assessment.score, after: area.score };
  });
  return { evaluatedAt: now.toISOString(), policy: policy.id, dimensions, improvements, regressions, unavailable,
    coverage: after.assessment.coverage.ratio, changed: !!(improvements.length || regressions.length ||
      dimensions.some(area => area.before !== area.after)), reusedChecks: reuse.reused };
}

export function reviewCommits(base: string, head: string, policy = defaultPolicy) {
  return compareTrees(readTree(base), readTree(head), policy);
}

export function reviewSummary(result: ReturnType<typeof compareTrees>) {
  return ["## Buildmarks · Project changes", "", "| Area | Base | Head |", "| --- | ---: | ---: |",
    ...result.dimensions.map(area => "| " + area.key + " | " + (area.before ?? "—") + " | " + (area.after ?? "—") + " |"),
    "", "Improved · " + (result.improvements.join(", ") || "None"),
    "", "Regressed · " + (result.regressions.join(", ") || "None"),
    "", "Unavailable · " + (result.unavailable.join(", ") || "None"),
    "", "Tree metadata only. Coverage " + Math.round(result.coverage * 100) + "%", ""].join("\n");
}
