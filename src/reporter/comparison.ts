import type { PolicyComparison } from "../evaluation/comparison.js";
import { dimensionLabels } from "../shared/types.js";
import { privateLocalPublicCommitWarning } from "../shared/private-local-warning.js";
import { escapeHtml, reportStyles } from "./static-report.js";

export function format(value: number | null, signed = false) {
  if (value === null) return "—";
  return (signed && value > 0 ? "+" : "") + escapeHtml(String(value));
}

export function cells(change: PolicyComparison["overall"]) {
  return `<td>Before ${format(change.before)}</td><td>After ${format(change.after)}</td>
    <td>Change ${format(change.delta, true)}</td>`;
}

export function renderPolicyComparisonHtml(report: PolicyComparison): string {
  const policies = [report.before, report.after].map(({ policy, reproduction, status }, index) =>
    `<div class="item"><strong>${index === 0 ? "Before" : "After"}</strong>
    <p>${escapeHtml(policy.id)} ${escapeHtml(policy.version)} · ${escapeHtml(status)}</p>
    <small>${escapeHtml(reproduction.policyHash)}</small></div>`).join("");
  const dimensions = report.dimensions.map(row => {
    const weight = format(row.beforeWeight) + " → " + format(row.afterWeight);
    return `<tr><th scope="row">${dimensionLabels[row.id]}<small>Weight ${weight}</small></th>${cells(row)}</tr>`;
  }).join("");
  const projects = report.evaluations.map(repo => {
    const changes = repo.dimensions.map(row => {
      const checks = row.checks.map(check => {
        const outcome = check.observed === null ? check.applicability : check.observed ? "met" : "unmet";
        const points = check.pointsAvailable === 0 ? "Not scored"
          : format(check.pointsAwarded) + "/" + format(check.pointsAvailable) + " points";
        return `<li>${escapeHtml(check.action)} <code>${escapeHtml(check.criterionId)}</code> · ${escapeHtml(outcome)}
          · ${points}</li>`;
      }).join("");
      const cap = row.beforeCap === row.afterCap ? "" : row.afterCap ? "Score cap applied" : "Score cap removed";
      if (!checks && !cap && row.before === row.after && row.beforeApplicability === row.afterApplicability) return "";
      return `<p><strong>${dimensionLabels[row.id]}</strong> ${format(row.before)} → ${format(row.after)} ${cap}</p>
        ${checks ? "<ul>" + checks + "</ul>" : ""}`;
    }).join("");
    return `<article><h3>${escapeHtml(repo.owner + "/" + repo.name)}</h3>
      <p>${format(repo.overall.before)} → ${format(repo.overall.after)} · Change ${format(repo.overall.delta, true)}</p>
      ${renderProjectChange(repo.project)}
      ${changes || "<p>Project area scores and checks are unchanged.</p>"}</article>`;
  }).join("");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>Buildmarks policy comparison</title>${reportStyles}</head>
    <body><main class="checks"><header><h1>Policy comparison</h1>
    ${report.visibility === "private-local" ? '<p class="warning">' + escapeHtml(privateLocalPublicCommitWarning) + "</p>" : ""}
    <p>${escapeHtml(report.username)} · ${escapeHtml(report.evaluatedAt)}</p>
    <p>Both policies use the same snapshot. Differences reflect policy changes, not project activity.
    A dash means a score or difference is unavailable.</p>
    <div class="grid">${policies}</div></header>
    <section><h2>Profile</h2><table><tbody><tr><th scope="row">Overall</th>${cells(report.overall)}</tr>
    ${dimensions}</tbody></table></section>
    <section><h2>Projects</h2>${projects || "<p>No eligible projects.</p>"}</section>
    </main></body></html>`;
}

export function renderProjectChange(project: PolicyComparison["evaluations"][number]["project"]) {
  if (!project) return "";
  function describe(policy: NonNullable<PolicyComparison["evaluations"][number]["project"]>["before"]) {
    return policy ? escapeHtml(policy.id + " " + policy.version + " · " + policy.hash) : "None";
  }
  const rows = project.dimensions.map(area => {
    const changes = [...area.added.map(key => "Added " + key), ...area.removed.map(key => "Removed " + key)];
    return `<li>${escapeHtml(area.label)} · ${format(area.before)} → ${format(area.after)}
      · Change ${format(area.delta, true)} ${escapeHtml(changes.join(", "))}</li>`;
  }).join("");
  return `<h4>Project policy</h4><p>${escapeHtml(project.beforeKind)} → ${escapeHtml(project.afterKind)}
    · ${project.comparable ? "Same policy" : "Not comparable"}</p>
    <p><code>${describe(project.before)}</code> → <code>${describe(project.after)}</code></p><ul>${rows}</ul>`;
}
