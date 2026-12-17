import type { HistoryReport } from "../evaluation/history.js";
import { dimensionLabels } from "../shared/types.js";
import { privateLocalPublicCommitWarning } from "../shared/private-local-warning.js";
import { escapeHtml, reportStyles } from "./static-report.js";
import { cells, format, renderProjectChange } from "./comparison.js";

type Interval = HistoryReport["intervals"][number];
const labels = { maintained: "Maintained", resolved: "Resolved", regressed: "Regressed", coverage: "Evidence changed", applicability: "Scope changed" };

function membership(label: string, items: Interval["newlyObserved"]) {
  if (!items.length) return "";
  return `<p><strong>${label}</strong> ${items.map(item => escapeHtml(item.owner + "/" + item.name)).join(", ")}</p>`;
}

function renderInterval(interval: Interval): string {
  const dimensions = interval.dimensions.map(area =>
    `<tr><th scope="row">${dimensionLabels[area.id]}</th>${cells(area)}</tr>`).join("");
  const projects = interval.projects.map(project => {
    const changes = [...project.checks, ...project.timeChecks].map((item, index) => {
      const label = index < project.checks.length ? labels[item.kind] : "Time elapsed";
      return `<li>${label} · <code>${escapeHtml(item.criterionId)}</code> · ${escapeHtml(item.before)} → ${escapeHtml(item.after)}</li>`;
    }).join("");
    const title = project.renamed ? project.previousName + " → " + project.name : project.name;
    const reason = project.beforeKind !== project.afterKind ? "Project kind changed"
      : project.checks.some(check => check.kind === "coverage") ? "Evidence coverage changed"
      : "Insufficient comparable evidence";
    const summary = project.comparable
      ? `${format(project.overall.before)} → ${format(project.overall.after)} · Change ${format(project.overall.delta, true)}`
      : "Excluded from the score comparison · " + reason;
    return `<article><h3>${escapeHtml(title)}</h3><p>${summary}</p>
      ${renderProjectChange(project.project)}
      ${project.timeChecks.length ? `<p>Effect of time alone · ${format(project.timeEffect.before)} → ${format(project.timeEffect.after)}</p>` : ""}
      ${changes ? "<ul>" + changes + "</ul>" : "<p>No check changed.</p>"}</article>`;
  }).join("");
  return `<section><h2>${escapeHtml(interval.from)} → ${escapeHtml(interval.to)}</h2>
    <p>Score comparison uses ${interval.comparableCount} of ${interval.projects.length} matched public projects.</p>
    <p>Checks across all matches · ${interval.resolved} resolved · ${interval.regressed} regressed · ${interval.timeChanges} time-related changes</p>
    ${membership("Newly observed", interval.newlyObserved)}
    ${membership("No longer observed", interval.noLongerObserved)}
    ${interval.comparableCount ? `<table><tbody><tr><th scope="row">Overall</th>${cells(interval.overall)}</tr>${dimensions}</tbody></table>`
      : "<p>No comparable scores for this period.</p>"}${projects}</section>`;
}

export function renderHistoryHtml(report: HistoryReport): string {
  const latest = report.maintenance?.[0];
  const summaries = report.maintenance?.filter(period => period.intervals).map(period => `<article class="item">
    <h3>Last ${format(period.days)} days</h3>
    <p>${escapeHtml(period.from!)} → ${escapeHtml(period.asOf)} · ${format(period.intervals)} complete intervals</p>
    <p>Newly observed projects ${format(period.newlyObserved)} · Checks maintained against time decay ${format(period.maintained)}</p>
    <p>Resolved checks ${format(period.resolved)} · Regressions ${format(period.regressed)}</p>
    <p>CI recoveries ${format(period.ciRecovered)} of ${format(period.ciCompared)} compared · Stable releases observed ${format(period.stableReleases)}</p>
    ${period.prior ? `<p>Previous window · ${escapeHtml(period.prior.from)} → ${escapeHtml(period.prior.to)}
      · ${period.prior.intervals} intervals</p><p>Change in resolved checks ${format(period.resolved! - period.prior.resolved, true)}
      · Change in regressions ${format(period.regressed! - period.prior.regressed, true)}</p>` : ""}</article>`).join("");
  const rows = report.points.map(point => `<tr><th scope="row">${escapeHtml(point.collectedAt)}</th>
    <td>Score ${format(point.score)}</td><td>Reviewed ${point.selection.evaluatedCount}</td>
    <td>Missed ${point.selection.missedCount}</td><td>Private ${point.privateCount}</td></tr>`).join("");
  const local = report.intervals.some(interval => interval.projects.some(project => project.identity === "local"));
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>Buildmarks project history</title>${reportStyles}</head>
    <body><main class="checks"><header><h1>${escapeHtml(report.username)} · Project history</h1>
    ${report.visibility === "private-local" ? '<p class="warning">' + escapeHtml(privateLocalPublicCommitWarning) + " Private projects are never matched across dates.</p>" : ""}
    <p>Policy ${escapeHtml(report.policy.id)} ${escapeHtml(report.policy.version)} · Scoring rules ${escapeHtml(report.methodologyVersion)}</p>
    <p>Each row shows the full sample at collection time. Each interval compares matched public projects at the later date. A dash means no score is available.</p>
    <p>Changes in access, scanning limits or collection failures can change which projects appear. Missing projects are not assumed deleted.</p>
    ${local ? "<p>Imported local projects are matched by owner and name. Renames cannot be confirmed.</p>" : ""}
    </header>
    ${latest ? `<section><h2>Latest sample</h2><p>${escapeHtml(latest.asOf)} · ${format(latest.repositories)} repositories</p>
      <p>Open unanswered for 30+ days ${format(latest.longUnanswered)} of ${format(latest.checkedIssues)} issues checked</p>
      <p>Projects with missing or incomplete detail ${format(latest.unavailable)}</p></section>` : ""}
    ${summaries ? `<section><h2>Maintenance</h2><div class="grid">${summaries}</div></section>` : ""}
    <section><h2>Snapshots</h2><table><tbody>${rows}</tbody></table></section>
    ${report.intervals.length ? report.intervals.slice().reverse().map(renderInterval).join("") :
      "<section><h2>Baseline recorded</h2><p>Add a later snapshot to see changes.</p></section>"}
    </main></body></html>`;
}
