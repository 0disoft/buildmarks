import { replaySnapshot } from "./replay.js";
import type { ObservationSnapshot } from "../snapshot/snapshot.js";
import type { ProjectPolicySet } from "./project-policy.js";

export interface WorkspaceSource {
  owner: string;
  requests: number;
  failures: number;
  status: "ok" | "partial" | "failed" | "budget";
  hash?: string;
}

export function analyzeWorkspace(name: string, inputs: ObservationSnapshot[], sources: WorkspaceSource[],
  previous?: string[], projectPolicies?: ProjectPolicySet) {
  const projects = [];
  const seen = new Set<string>();
  const groups = new Map<string, { kind: string; policy: string; hash: string; projects: number;
    met: number; checked: number; unavailable: number; checks: Record<string, { met: number; checked: number }> }>();
  const missing = new Map<string, number>();
  const actions = new Map<string, { label: string; effort: string; count: number }>();
  const accounts = [];
  for (const snapshot of inputs) {
    if (!snapshot.collectedAt || (snapshot.signalVisibility?.reportVisibility ?? "public-safe") !== "public-safe" ||
      snapshot.signalVisibility?.privateRepositoriesIncluded || snapshot.repositories.some(repo =>
        repo.visibility === "private" || repo.redactedName || !/^github:[1-9]\d*$/.test(repo.id) ||
        repo.owner.toLowerCase() !== snapshot.username.toLowerCase())) {
      throw new Error("Workspace requires dated public GitHub snapshots with matching owners");
    }
    const report = replaySnapshot(snapshot, projectPolicies ? { projectPolicies: { ...projectPolicies, ignoreMissingRepositories: true } } : {});
    accounts.push(report);
    const observations = new Map(snapshot.repositories.map(repo => [repo.id, repo.observations]));
    const included = new Set<string>();
    for (const repo of report.evaluations) {
      if (seen.has(repo.id)) continue;
      seen.add(repo.id);
      included.add(repo.id);
      const kind = repo.repositoryKind.kind;
      const project = repo.project!;
      const key = kind + "/" + project.policyHash;
      if (!groups.has(key)) groups.set(key, { kind, policy: project.policyId, hash: project.policyHash,
        projects: 0, met: 0, checked: 0, unavailable: 0, checks: {} });
      const group = groups.get(key)!;
      group.projects++;
      const selected = new Set(project.dimensions.flatMap(area => area.criteria));
      const unavailable: string[] = [];
      const gaps: string[] = [];
      for (const decision of repo.trace!.decisions) {
        const id = decision.criterionId;
        if (!selected.has(id) || decision.status === "not-applicable") continue;
        const counts = group.checks[id] ??= { met: 0, checked: 0 };
        if (decision.status === "unavailable") {
          group.unavailable++;
          unavailable.push(id);
          continue;
        }
        group.checked++;
        counts.checked++;
        if (decision.status === "met") {
          group.met++;
          counts.met++;
        } else {
          gaps.push(id);
          missing.set(id, (missing.get(id) ?? 0) + 1);
        }
      }
      const pushed = observations.get(repo.id)!.pushedAt;
      const inactiveDays = pushed.state === "observed"
        ? Math.max(0, Math.floor((Date.parse(snapshot.collectedAt) - Date.parse(pushed.value)) / 86400000)) : null;
      projects.push({ id: repo.id, name: repo.owner + "/" + repo.name, kind, policy: project.policyId,
        policyHash: project.policyHash, score: repo.assessment.score, projectScore: project.assessment.score,
        inactiveDays, maintenanceCandidate: inactiveDays !== null && inactiveDays >= 180, gaps, unavailable });
    }
    for (const item of report.improvements ?? []) {
      if (!included.has(item.repositoryId)) continue;
      const action = actions.get(item.action) ?? { label: item.label, effort: item.effort, count: 0 };
      action.count++;
      actions.set(item.action, action);
    }
  }
  const prior = new Set(previous);
  const summary = {
    schemaVersion: "buildmarks-workspace-report/v1", name, sources: sources.map(source => ({
      ...source, collectedAt: inputs.find(item => item.username.toLowerCase() === source.owner)?.collectedAt ?? null
    })),
    requests: sources.reduce((sum, item) => sum + item.requests, 0),
    groups: [...groups.values()].map(group => ({ ...group, ratio: group.checked ? group.met / group.checked : null })),
    missing: [...missing].map(([criterion, count]) => ({ criterion, count })).sort((a,b) => b.count - a.count),
    recommendations: [...actions].map(([action, values]) => ({ action, ...values })).sort((a,b) => b.count - a.count),
    membership: previous ? { added: [...seen].filter(id => !prior.has(id)),
      noLongerObserved: previous.filter(id => !seen.has(id)), retained: previous.filter(id => seen.has(id)).length } : null,
    projects
  };
  return { accounts, summary };
}

export type WorkspaceReport = ReturnType<typeof analyzeWorkspace>["summary"];
