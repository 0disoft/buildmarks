import { defaultProjectPolicies, renderProjectPolicyCard, type ProjectPolicySet, refreshGitHub, type RefreshOptions, analyzeHistory, renderHistoryCard, renderHistoryHtml, replaySnapshot, comparePolicies, defaultPolicy, verifyEvaluation, evaluateSnapshot, importLegacyProfile, renderUserSignalCard, type EvaluationReport } from "../../dist/index.js";

const options: RefreshOptions = { username: "package-consumer", forceRefresh: true };
const refresh = () => refreshGitHub(options);
void refresh;
const snapshot = importLegacyProfile({ username: "package-consumer", repositories: [] });
const history = analyzeHistory([{ ...snapshot, collectedAt: new Date(0).toISOString() }]);
renderHistoryCard(history);
renderHistoryHtml(history);
const recorded = replaySnapshot(snapshot, { now: new Date(0) });
const projectPolicies: ProjectPolicySet = defaultProjectPolicies;
verifyEvaluation(snapshot, recorded, { projectPolicies });
for (const repo of recorded.evaluations) renderProjectPolicyCard(repo);
comparePolicies(snapshot, { after: defaultPolicy, now: new Date(0) });
const report: EvaluationReport = evaluateSnapshot(snapshot);
renderUserSignalCard(report, { layout: "compact", theme: "dark" });
renderUserSignalCard(report, { layout: "detailed" });
