import { evaluateSnapshot, importLegacyProfile, renderUserSignalCard, type EvaluationReport } from "../../dist/index.js";

const snapshot = importLegacyProfile({ username: "package-consumer", repositories: [] });
const report: EvaluationReport = evaluateSnapshot(snapshot);
renderUserSignalCard(report, { layout: "compact", theme: "dark" });
renderUserSignalCard(report, { layout: "detailed" });
