import type { WorkspaceReport } from "../evaluation/workspace.js";
import { escapeHtml, reportStyles } from "./static-report.js";

type Cell = string | number | null;

function table(headers: string[], rows: Cell[][]) {
  if (!rows.length) return "<p>None</p>";
  const header = headers.map(label => "<th>" + escapeHtml(label) + "</th>").join("");
  const body = rows.map(row => "<tr>" + row.map((value, i) =>
    '<td data-label="' + escapeHtml(headers[i]!) + '">' + escapeHtml(String(value ?? "—")) + "</td>").join("") + "</tr>").join("");
  return "<table><thead><tr>" + header + "</tr></thead><tbody>" + body + "</tbody></table>";
}

function csvRow(values: Cell[]) {
  return values.map(value => {
    const text = String(value ?? "");
    const safe = /^[\s]*[=+@-]/.test(text) ? "'" + text : text;
    return '"' + safe.replaceAll('"', '""') + '"';
  }).join(",");
}

export function workspaceExports(report: WorkspaceReport) {
  const { projects, sources, groups, missing, recommendations, membership } = report;
  const columns = ["Project", "Kind", "Policy", "Common score", "Project score", "Days since push", "Unavailable"];
  const rows = projects.map(item => [item.name, item.kind, item.policy, item.score, item.projectScore,
    item.inactiveDays, item.unavailable.join(" ")]);
  const csv = [csvRow(["ID", ...columns, "Missing checks", "Policy hash"]), ...projects.map((item, index) =>
    csvRow([item.id, ...rows[index]!, item.gaps.join(" "), item.policyHash]))].join("\r\n") + "\r\n";
  const title = escapeHtml(report.name);
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>${title} · Buildmarks</title>${reportStyles}
    <style>@media (max-width:42rem){td::before{content:attr(data-label) " · ";color:var(--muted)}}</style></head>
    <body><main class="checks"><header><h1>${title}</h1>
    <p>${projects.length} public projects · ${report.requests} requests</p>
    ${membership ? `<p>${membership.retained} retained · ${membership.added.length} newly observed · ${membership.noLongerObserved.length} no longer observed</p>` : ""}
    </header><section><h2>Collection</h2>
    ${table(["Owner", "Collected", "Status", "Requests", "Failures"], sources.map(s =>
      [s.owner, s.collectedAt, s.status, s.requests, s.failures]))}</section>
    <section><h2>Project policy coverage</h2>
    ${table(["Kind", "Policy", "Projects", "Passed / checked", "Pass rate", "Unavailable"], groups.map(g =>
      [g.kind, g.policy, g.projects, g.met + " / " + g.checked, g.ratio === null ? null : Math.round(g.ratio * 100) + "%", g.unavailable]))}
    ${groups.map(g => "<h3>" + escapeHtml(g.kind + " · " + g.policy) + "</h3>" +
      table(["Check", "Passed", "Checked"], Object.entries(g.checks).map(([key, counts]) =>
        [key, counts.met, counts.checked]))).join("")}</section>
    <section><h2>Suggested additions</h2>${table(["Action", "Effort", "Projects"],
      recommendations.map(item => [item.label, item.effort, item.count]))}</section>
    <section><h2>Missing project checks</h2>${table(["Check", "Projects"], missing.map(item => [item.criterion, item.count]))}</section>
    <section><h2>No push in 180 days</h2>${table(["Project", "Days since push"], projects.filter(item =>
      item.maintenanceCandidate).map(item => [item.name, item.inactiveDays]))}</section>
    <section><h2>Projects</h2>${table(columns, rows)}</section></main></body></html>`;
  return { csv, html, json: JSON.stringify(report, null, 2) + "\n" };
}
