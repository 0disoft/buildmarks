import { reportView, type ProfileView, type RepositoryView } from "../renderer/report-view.js";
import { weightLabel } from "../evaluation/measurement.js";
import type { EvaluationReport, RepositoryEvaluation } from "../evaluation/report.js";
import type { CodebaseShapeSignals } from "../shared/types.js";
import type { CriterionDecision } from "../evaluation/trace.js";
import { reportDisplayPolicy } from "../shared/report-policy.js";
import {
  dimensionLabels,
  scoringMethodologyVersion,
  signalTypeDisplayLabels,
  signalDimensions,
  type ProfileInput,
  type RepoSignal,
  type RepoSignalV2,
  type ScoringMethodologyVersion,
  type SignalDimension,
  type UserSignalGapsReport,
  type UserSignalReport,
  type UserSignalReportV2
} from "../shared/types.js";
import { privateLocalPublicCommitWarning } from "../shared/private-local-warning.js";
import { analyzeSignalGapsWithSelection } from "../scoring/gaps.js";
import { scoreUserProfile, type ScoreUserProfileOptions } from "../scoring/score-user.js";
import { resolveEvaluationTime } from "../shared/evaluation-time.js";
import { resolveProfilePersona } from "../scoring/profile-persona.js";

export interface BuildmarksStaticReport {
  version: 1;
  profile: UserSignalReport;
  gaps: UserSignalGapsReport;
  repositories: RepoSignal[];
}

export interface BuildmarksStaticReportV2 extends BuildmarksStaticReport {
  schemaVersion: "buildmarks-report/v1";
  methodologyVersion: ScoringMethodologyVersion;
  profile: UserSignalReportV2;
  repositories: RepoSignalV2[];
}

export interface CreateStaticReportOptions extends ScoreUserProfileOptions {}

export function createStaticReport(
  profile: ProfileInput,
  options: CreateStaticReportOptions = {}
): BuildmarksStaticReportV2 {
  const now = resolveEvaluationTime(options.now, profile.generatedAt);
  const scoredProfile = scoreUserProfile(profile, { ...options, now });
  const gaps = analyzeSignalGapsWithSelection(profile, {
    ...(options.maxRepositories === undefined ? {} : { maxRepositories: options.maxRepositories }),
    now
  }, scoredProfile.topRepos);

  return {
    version: 1,
    schemaVersion: "buildmarks-report/v1",
    methodologyVersion: scoringMethodologyVersion,
    profile: scoredProfile,
    gaps,
    repositories: scoredProfile.topRepos
  };
}

function renderQuality(report: EvaluationReport) {
  const { evaluatedCount, attemptedCount, eligibleCount } = report.profile.selection;
  const delivery = report.delivery;
  const totals = [`Reviewed ${evaluatedCount} / ${Math.max(attemptedCount, eligibleCount)}`];
  const gaps: string[] = [];
  if (delivery) {
    const runs = delivery.repositories.filter(item => item.ci?.latestConclusion);
    totals.push(runs.length ? "Latest CI success " + runs.filter(item => item.ci?.latestConclusion === "success").length +
      " / " + runs.length : "No completed CI runs", "Extra requests " + delivery.requests + " / " + delivery.budget);
    let stale = 0;
    const byId = new Map(report.evaluations.map((repo, index) => [repo.id, { repo, index }]));
    for (const item of delivery.repositories) {
      const match = byId.get(item.repositoryId);
      const warnings: string[] = [];
      for (const [key, value] of Object.entries(item.measurements ?? {})) {
        if (value.lastSuccessAt && Date.parse(value.lastSuccessAt) < Date.parse(report.profile.generatedAt) - 86400000) {
          stale++;
          warnings.push(key + " over 24h old");
        }
        if (value.state === "observed" || value.state === "empty") continue;
        const reason = value.state === "not-applicable" ? "not collected or inapplicable" :
          value.state === "unavailable" ? "unavailable" : value.state;
        warnings.push(key + " " + reason);
      }
      if (item.unavailable.length) warnings.push(...item.unavailable);
      if (warnings.length && match) {
        const name = escapeHtml(match.repo.owner + "/" + match.repo.name);
        gaps.push(`<li><a href="#${match.repo.trace ? "checks-" + match.index : "projects"}">${name}</a> ${escapeHtml(warnings.join(" · "))}</li>`);
      }
    }
    totals.push(stale + " observations over 24h old");
  } else totals.push("CI and release details not collected");
  return `<div class="quality">${totals.map(value => "<strong>" + escapeHtml(value) + "</strong>").join("")}</div>
    ${gaps.length ? '<a href="#quality">Review collection gaps (' + gaps.length + ' projects)</a>' : ""}
    ${gaps.length ? '<section id="quality" class="checks"><h2>Collection gaps</h2><ul>' + gaps.join("") + "</ul></section>" : ""}`;
}

function renderDelivery(report: EvaluationReport) {
  const delivery = report.delivery;
  if (!delivery) return "";
  const indices = new Map(report.evaluations.map((repo, index) => [repo.id, index]));
  const collaboration: string[] = [];
  const rows = delivery.repositories.map(record => {
    const index = indices.get(record.repositoryId) ?? -1;
    const repo = report.evaluations[index];
    const ci = record.ci;
    const release = record.releases;
    const pulls = record.collaboration;
    const activity = record.activity;
    function sample(label: string, group: { total: number; checked: number; responded: number; open: number }) {
      if (!group.total) return label + " · No external items observed";
      const response = group.checked ? group.responded + " of " + group.checked + " checked received a maintainer response"
        : "Responses unavailable";
      return label + " · " + group.total + " external, " + group.open + " open · " + response;
    }
    const checks = record.included && !record.included.includes("ci") ? "Runs not requested" : !ci ? "Runs unavailable" : !ci.recentCompletedRuns ? "No eligible runs" :
      (ci.repeatedFailures ? "Repeated failures" : "Latest " + ci.latestConclusion) +
      " · " + ci.successfulRuns + " successful, " + ci.failedRuns + " failed";
    const intervals = release?.intervalsDays.length ? release.intervalsDays.join(", ") + " days" : "Insufficient history";
    const notes = (value: boolean | null) => value === null ? "unknown" : value ? "yes" : "no";
    const published = record.included && !record.included.includes("releases") ? "Releases not requested" : !release ? "Releases unavailable" :
      release.stable + " stable, " + release.prereleases + " prereleases" + (release.sampleLimited ? " (sample)" : "") +
      " · Latest stable " + (release.latestStableAt ?? "none") + " · Notes " + notes(release.hasNotes) +
      " · Assets " + notes(release.hasAssets) + " · Changelog match " + notes(record.changelogMatch);
    const title = escapeHtml(repo ? repo.owner + "/" + repo.name : record.repositoryId);
    if (activity || pulls) collaboration.push(`<article data-repo="${index}"><h3>${title}</h3>
      ${pulls ? "<p>Merged pull requests · " + escapeHtml(pulls.mergedPulls + " of " + pulls.closedPulls + " closed") + "</p>" : ""}
      ${activity ? `<h4>Public collaboration</h4>
        <p>${escapeHtml(activity.sampledItems + " items updated in 90 days" + (activity.sampleLimited ? " (limited sample)" : ""))}</p>
        <p>${escapeHtml(sample("Issues", activity.issues))}</p>
        ${activity.issues.checked ? "<p>" + escapeHtml("Open unanswered for 30+ days · " + activity.issues.longUnanswered +
          " · Median first response " + (activity.issues.medianFirstResponseMinutes === null ? "unavailable" : activity.issues.medianFirstResponseMinutes + " min")) + "</p>" : ""}
        <p>${escapeHtml(sample("Pull requests", activity.pulls))}</p>
        <p>${escapeHtml("External PR authors " + activity.pulls.externalContributors + " · Reviewed " +
          (activity.pulls.checked ? activity.pulls.reviewed : "unknown") + " · Contribution guide " + (activity.pulls.contributionGuide ? "found" : "not detected"))}</p>` : ""}
      </article>`);
    const gaps = record.unavailable.length ? "Unavailable · " + record.unavailable.join(", ") : "";
    return `<article data-repo="${index}"><h3>${escapeHtml(repo ? repo.owner + "/" + repo.name : record.repositoryId)}</h3>
      <p>CI configuration ${record.configured ? "found" : "not detected"} · ${escapeHtml(checks)}</p>
      <p>${escapeHtml(published)}</p>
      ${release ? "<p>Stable release intervals over 365 days · " + escapeHtml(intervals) + "</p>" : ""}
      ${record.measurements ? "<p>" + escapeHtml(Object.entries(record.measurements).map(([key, value]) =>
        key + " · " + value.state + (value.sampleSize === null ? "" : " (" + value.sampleSize + ")")).join(" / ")) + "</p>" : ""}
      ${gaps ? "<p>" + escapeHtml(gaps) + "</p>" : ""}
      <small>Observed ${escapeHtml(record.observedAt)}</small></article>`;
  }).join("");
  return `<section class="checks" id="delivery"><h2>Actions and releases</h2>
    <p>${escapeHtml(delivery.level + " · " + delivery.requests + " additional requests of " + delivery.budget +
      " · " + delivery.cacheHits + " cached projects")} · Does not affect scores</p>${rows}</section>
    <section class="checks" id="collaboration"><h2>Collaboration</h2>
    ${collaboration.join("") || "<p>No collaboration sample collected.</p>"}</section>`;
}

function explorer(report: EvaluationReport, historyLink: boolean) {
  const featured = new Set(report.views.featuredRepositoryIds);
  const indices = new Map(report.evaluations.map((repo, index) => [repo.id, index]));
  const counts = new Map<string, number>();
  const actions = (report.improvements ?? []).map(action => {
    const index = indices.get(action.repositoryId);
    if (index === undefined) return "";
    const repo = report.evaluations[index]!;
    counts.set(repo.id, (counts.get(repo.id) ?? 0) + 1);
    const project = action.projectDelta === undefined ? "" : " · Project " +
      (action.projectDelta === null ? "not scored" : (action.projectDelta > 0 ? "+" : "") + action.projectDelta);
    const links = action.criterionIds.map(id => repo.trace
      ? `<a href="#check-${index}-${escapeHtml(id)}">${escapeHtml(id)}</a>` : escapeHtml(id)).join(" ");
    const delta = action.delta === null ? "Not scored" : (action.delta > 0 ? "+" : "") + action.delta;
    return `<tr data-repo="${index}"><th>${escapeHtml(repo.name)}<small>Add ${escapeHtml(action.label)}</small></th>
      <td>Common ${escapeHtml(String(delta) + project)} <small>${action.changedCriteria.length} checks changed · ${escapeHtml(action.effort)} effort</small></td>
      <td>${links}</td></tr>`;
  }).join("");
  const rows = report.evaluations.map((repo, index) => {
    const checks = Object.entries(repo.dimensions).flatMap(([area, value]) => value.criteria.map(c => {
      const status = c.applicability === "not-applicable" ? "not-applicable" : c.observed === null ? "unavailable" : c.observed ? "met" : "unmet";
      return area + "/" + status;
    }));
    for (const decision of repo.trace?.decisions ?? []) {
      checks.push(decision.criterionId.split(".")[0] + "/" + decision.status);
    }
    const name = escapeHtml(repo.owner + "/" + repo.name);
    const score = repo.assessment.score;
    const checked = Math.round(repo.assessment.coverage.ratio * 100);
    const count = counts.get(repo.id) ?? 0;
    const selected = featured.has(repo.id);
    const kind = escapeHtml(repo.repositoryKind.kind);
    return `<tr data-repo="${index}" data-name="${name}" data-kind="${kind}" data-featured="${selected}"
      data-score="${score ?? -1}" data-checked="${checked}" data-count="${count}" data-checks="${escapeHtml([...new Set(checks)].join(" "))}">
      <th>${repo.trace ? `<a href="#checks-${index}">${name}</a>` : name}<small>${kind}${selected ? " · Featured" : ""}</small>
      <small>${escapeHtml(repo.id)}</small></th><td>${score === null ? "Not scored" : score + "/100"}</td>
      <td>${checked}% checked</td><td>${count} improvements</td></tr>`;
  }).join("");
  const kinds = [...new Set(report.evaluations.map(repo => repo.repositoryKind.kind))].sort();
  return {
    navigation: `<nav class="navigation" aria-label="Report"><a href="#overview">Overview</a><a href="#projects">Projects</a>
      <a href="#improvements">Improvements</a>
      ${report.delivery ? '<a href="#delivery">CI &amp; Releases</a><a href="#collaboration">Collaboration</a>' : ""}
      ${historyLink ? '<a href="buildmarks-history.html">History</a>' : ""}</nav>`,
    projects: `
      <section class="checks" id="projects"><h2>Projects</h2>
      <form id="filters" hidden>
        <label>Project<input type="search" name="query" placeholder="Search name or ID"></label>
        <label>Scope<select name="scope"><option value="">All projects</option><option value="true">Featured</option><option value="false">Other projects</option></select></label>
        <label>Kind<select name="kind"><option value="">All kinds</option>${kinds.map(kind => `<option>${escapeHtml(kind)}</option>`).join("")}</select></label>
        <label>Area<select name="area"><option value="">All areas</option>${signalDimensions.map(key => `<option value="${key}">${dimensionLabels[key]}</option>`).join("")}</select></label>
        <label>Decision<select name="decision"><option value="">All decisions</option>${Object.entries(decisionLabels).map(([key, label]) => `<option value="${key}">${label}</option>`).join("")}</select></label>
        <label>Sort<select name="sort"><option value="name">Name</option><option value="score">Highest score</option><option value="checked">Most checked</option><option value="count">Most improvements</option></select></label>
        <button type="reset">Reset</button><output aria-live="polite"></output>
      </form>
      <table><thead><tr><th>Repository</th><th>Score</th><th>Checks</th><th>Actions</th></tr></thead><tbody>${rows}</tbody></table></section>`,
    actions: `<p class="muted">Estimated repository points for one change at a time. Combined effects can differ.</p>
      <table><thead><tr><th>Project and action</th><th>Estimated change</th><th>Related checks</th></tr></thead><tbody>${actions}</tbody></table>
      <p id="no-actions" ${actions ? "hidden" : ""}>No measured improvements for these projects.</p>`
  };
}

// With scripting disabled noscript contains the original static, escaped tables.
// With scripting enabled the browser keeps them as text until a project is selected.
function renderDetails(evaluations: readonly RepositoryEvaluation[]) {
  return renderChecks(evaluations) + renderProjectAssessments(evaluations);
}

const explorerScript = `<script type="text/javascript">
(() => {
  const form = document.getElementById("filters");
  const body = document.querySelector("#projects tbody");
  const rows = Array.from(body?.rows || []);
  const related = document.querySelectorAll("#improvements [data-repo], article[data-repo]");
  const tabs = document.querySelectorAll(".navigation a[href^='#']");
  const sections = document.querySelectorAll("main > section, main > header");
  const sources = new Map();
  for (const node of document.querySelectorAll("noscript[data-detail], noscript[data-policy]")) {
    const id = node.dataset.detail ?? node.dataset.policy;
    if (!sources.has(id)) sources.set(id, {});
    sources.get(id)[node.dataset.detail ? "checks" : "policy"] = node;
  }
  function filter() {
    const values = Object.fromEntries(new FormData(form));
    const visible = new Set();
    const sort = values.sort;
    rows.sort((a,b) => (sort === "name" ? 0 : b.dataset[sort] - a.dataset[sort]) || a.dataset.name.localeCompare(b.dataset.name));
    for (const row of rows) {
      const data = row.dataset;
      const matches = (!values.area && !values.decision) || data.checks.split(" ").some(pair => {
        const [area,status] = pair.split("/");
        return (!values.area || area === values.area) && (!values.decision || status === values.decision);
      });
      row.hidden = !matches || (values.scope && data.featured !== values.scope) ||
        (values.kind && data.kind !== values.kind) || !row.cells[0].textContent.toLowerCase().includes(values.query.trim().toLowerCase());
      if (!row.hidden) visible.add(data.repo);
      body.append(row);
    }
    for (const item of related) item.hidden = !visible.has(item.dataset.repo);
    form.querySelector("output").textContent = visible.size + " of " + rows.length + " projects";
    document.getElementById("no-actions").hidden = !!document.querySelector("#improvements tr[data-repo]:not([hidden])");
  }
  function route() {
    const hash = location.hash.slice(1);
    const match = /^checks?-([0-9]+)(?:-|$)/.exec(hash);
    const source = match && sources.get(match[1]);
    const tab = source ? "projects" : ["projects","improvements","delivery","collaboration"].includes(hash) ? hash : "overview";
    for (const link of tabs) {
      if (link.hash === "#" + tab) link.setAttribute("aria-current","page");
      else link.removeAttribute("aria-current");
    }
    for (const section of sections) {
      if (section.id === "checks" || section.id === "policies") section.hidden = !!form && !source;
      else section.hidden = (section.id || "overview") !== tab;
    }
    for (const key of ["checks","policy"]) {
      const detail = document.getElementById("selected-" + key);
      if (detail) detail.innerHTML = source?.[key]?.textContent || "";
    }
    const target = document.getElementById(hash);
    const back = document.querySelector('#selected-checks a[href^="buildmarks-report.html"]');
    if (back) back.search = location.search;
    if (source && target?.matches("tr")) target.classList.add("selected");
    if (source || hash === "quality") target?.scrollIntoView();
    else window.scrollTo(0,0);
  }
  if (form) {
    const params = new URLSearchParams(location.search);
    for (const field of form.querySelectorAll("[name]")) {
      const value = params.get(field.name);
      if (value && (!field.options || Array.from(field.options).some(option => option.value === value))) field.value = value;
    }
    function update() {
      filter();
      const url = new URL(location.href);
      for (const [key,value] of new FormData(form)) {
        if (value && !(key === "sort" && value === "name")) url.searchParams.set(key,value);
        else url.searchParams.delete(key);
      }
      url.hash = "projects";
      history.replaceState(null,"",url);
      for (const link of document.querySelectorAll('a[href^="buildmarks-evidence.html"]')) {
        link.search = url.search;
      }
      route();
    }
    form.hidden = false;
    form.addEventListener("input", update);
    form.addEventListener("reset", () => setTimeout(update,0));
    form.addEventListener("submit", event => event.preventDefault());
    filter();
  }
  for (const link of document.querySelectorAll('a[href^="buildmarks-evidence.html"], a[href^="buildmarks-report.html"]')) {
    link.search = location.search;
  }
  window.addEventListener("hashchange", route);
  route();
})();
</script>`;

export function renderEvidencePage(report: EvaluationReport) {
  const details = renderDetails(report.evaluations).replaceAll('href="#projects"', 'href="buildmarks-report.html#projects"');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>Project evidence</title>${reportStyles}</head><body><main>
    <a href="buildmarks-report.html#projects">Projects</a>
    ${report.profile.signalVisibility?.privateRepositoriesIncluded ? escapeHtml(privateLocalPublicCommitWarning) : ""}
    ${details}</main>${explorerScript}</body></html>`;
}

export function renderStaticReportHtml(input: BuildmarksStaticReport | EvaluationReport, evaluations: readonly RepositoryEvaluation[] = [], historyLink = false, split = false): string {
  const profile = "evaluations" in input ? reportView(input) : input.profile;
  const report = { profile, gaps: input.gaps, repositories: "evaluations" in input ? profile.topRepos : input.repositories };
  if ("evaluations" in input) evaluations = input.evaluations;
  const browse = "evaluations" in input && evaluations.length ? explorer(input, historyLink) : undefined;
  const hasInsufficientEvidence = report.profile.evidenceStatus === "insufficient";
  const persona = resolveProfilePersona(report.profile);
  const scopeSummary = report.profile.signalVisibility?.privateRepositoriesIncluded === true
    ? "Public GitHub plus owner-supplied private repositories · Private details cannot be checked independently · Not a ranking"
    : "Based on public GitHub repositories only · Not a ranking";
  const gapScope = report.gaps.signalVisibility?.privateRepositoriesIncluded === true
    ? "Suggestions drawn from the public and owner-supplied private repositories included in this local report."
    : "Suggestions drawn from the public repositories Buildmarks could review.";
  const dimensions = signalDimensions
    .filter((dimension) =>
      report.profile.unavailableDimensions?.includes(dimension) !== true &&
      report.profile.notApplicableDimensions?.includes(dimension) !== true
    )
    .map((dimension) => renderDimension(report.profile, dimension))
    .join("") || '<p class="muted">No project-area scores are available.</p>';
  const findings = report.profile.evidence.length === 0
    ? "<li>No project practices to show.</li>"
    : report.profile.evidence.map((item) => `<li>${escapeHtml(item.label)}</li>`).join("");
  const noGapsMessage = "No project suggestions are available for this report.";
  const gaps = report.gaps.gaps.length === 0
    ? `<li>${escapeHtml(noGapsMessage)}</li>`
    : report.gaps.gaps
      .slice(0, reportDisplayPolicy.htmlGapLimit)
      .map((gap) => `<li><strong>${escapeHtml(gap.repository)}</strong> · ${escapeHtml(dimensionLabels[gap.dimension])}: Could add ${escapeHtml(gap.missing.join(", "))}.</li>`)
      .join("");
  const repositories = report.repositories
    .map((repository) => renderRepository(repository))
    .join("") || '<p class="muted">No repository highlights to show.</p>';
  const limitations = report.profile.limitations.map((item) => `<li>${escapeHtml(item)}</li>`).join("");
  const privateLocalWarning = report.profile.signalVisibility?.reportVisibility === "private-local"
    ? `<p class="warning">${escapeHtml(privateLocalPublicCommitWarning)}</p>`
    : "";

  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Buildmarks report for ${escapeHtml(report.profile.username)}</title>
  ${reportStyles}
</head>
<body>
  <main>
    ${browse?.navigation ?? ""}
    <header id="overview">
      <p class="muted">Buildmarks static report</p>
      <h1>${escapeHtml(report.profile.username)}</h1>
      <p class="score">${hasInsufficientEvidence ? "Not scored" : `${report.profile.overall}/100`}</p>
      <p>${hasInsufficientEvidence ? "Buildmarks needs more project information before it can show a score" : escapeHtml(persona?.title ?? (report.profile.signalType ? signalTypeDisplayLabels[report.profile.signalType] : "Not scored"))} · ${escapeHtml(scopeSummary)}</p>
      ${persona === undefined ? "" : `<p>${escapeHtml(persona.description)}</p>`}
      <p class="muted">${escapeHtml(reviewSummary(report.profile))}</p>
      ${renderMeasurement(profile.assessment?.measurement)}
      ${"evaluations" in input ? renderQuality(input) : ""}
      ${privateLocalWarning}
      <p class="muted">Generated ${escapeHtml(report.profile.generatedAt)}</p>
    </header>

    <section>
      <h2>Project Areas</h2>
      <div class="grid">${dimensions}</div>
    </section>

    <section>
      <h2>What We Found</h2>
      <ul>${findings}</ul>
    </section>

    ${browse?.projects ?? ""}
    <section class="checks" id="improvements">
      <h2>Ways to Improve</h2>
      <p class="muted">${escapeHtml(gapScope)}</p>
      ${browse && "improvements" in input ? browse.actions : `<ul>${gaps}</ul>`}
    </section>

    <section>
      <h2>Repository Highlights</h2>
      <div class="grid">${repositories}</div>
    </section>

    <section>
      <h2>Limitations</h2>
      <ul>${limitations}</ul>
    </section>
    ${"evaluations" in input ? renderDelivery(input) : ""}
    ${split ? "" : renderDetails(evaluations)}
  </main>
  ${browse ? explorerScript : ""}
</body>
</html>`;
  return split ? html.replaceAll('href="#check', 'href="buildmarks-evidence.html#check') : html;
}

function renderDimension(report: ProfileView, dimension: SignalDimension): string {
  if (report.dimensions[dimension] === undefined) return "";
  const score = safeScore(report.dimensions[dimension]);
  const assessment = report.dimensionAssessments?.[dimension];
  const detail = assessment === undefined
    ? ""
    : `<p class="muted">${Math.round(assessment.coverage.ratio * 100)}% checked</p>`;

  return `<article class="item">
    <h3>${escapeHtml(dimensionLabels[dimension])}</h3>
    <p><strong>${score}/100</strong></p>
    <div class="bar" aria-hidden="true"><div class="fill" style="width: ${score}%"></div></div>
    ${detail}
  </article>`;
}

function renderRepository(repository: RepositoryView): string {
  const kind = repository.repositoryKind?.kind ?? "general";
  const details = repository.evidence.length === 0
    ? "No repository highlights to show."
    : repository.evidence.slice(0, reportDisplayPolicy.htmlRepositoryEvidenceLimit).map((item) => escapeHtml(item.label)).join(" · ");
  return `<article class="item">
    <h3>${escapeHtml(repository.owner)}/${escapeHtml(repository.name)}</h3>
    <p><strong>${repository.assessment?.score === null ? "Not scored" : safeScore("overall" in repository ? repository.overall : repository.assessment.score) + "/100"}</strong></p>
    <p class="muted">${escapeHtml(formatRepositoryKind(kind))}</p>
    ${renderMeasurement(repository.assessment?.measurement)}
    <p class="muted">${details}</p>
  </article>`;
}

function renderMeasurement(scope: import("../shared/types.js").MeasurementScope | undefined) {
  if (!scope) return "";
  const missing = scope.missingDimensions.length ? " · Unavailable: " + scope.missingDimensions.join(", ") : "";
  return `<p class="muted">${escapeHtml(weightLabel(scope) + missing)}</p>`;
}

function reviewSummary(report: ProfileView): string {
  if (report.resultStatus === "unavailable") {
    return "Not enough project information yet";
  }
  const projectRatio = report.coverage?.ratio ?? 0;
  const repositoryRatio = report.selection?.checkedRatio ?? projectRatio;
  const checked = Math.round(Math.min(projectRatio, repositoryRatio) * 100);
  return report.resultStatus === "provisional"
    ? `Early look · ${checked}% checked`
    : `${checked}% checked`;
}

function formatRepositoryKind(value: string): string {
  return value === "cli"
    ? "CLI"
    : value.split("-").map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join(" ");
}

function safeScore(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.max(0, Math.min(100, Math.round(value)))
    : 0;
}

export function escapeHtml(value: string): string {
  return stripControlCharacters(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function stripControlCharacters(value: string): string {
  return value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "");
}

function describeObservation(value: boolean | string | CodebaseShapeSignals): string {
  if (typeof value === "boolean") return value ? "Present" : "Absent";
  if (typeof value === "string") return value;
  return [
    `${value.sourceFileCount} source files, ${value.testFileCount} tests (${(value.testToSourceRatio * 100).toFixed(1)}%)`,
    `${value.exampleFileCount} examples, ${value.oversizedSourceFileCount} oversized files`,
    `Median ${value.medianSourceFileBytes} bytes, 90th percentile ${value.p90SourceFileBytes} bytes`
  ].join(" · ");
}

const decisionLabels: Record<CriterionDecision["status"], string> = {
  met: "Met", unmet: "Unmet", unavailable: "Unknown", "not-applicable": "Not applicable"
};

function renderProjectAssessments(evaluations: readonly RepositoryEvaluation[]): string {
  const tables = evaluations.map((repo, index) => {
    const project = repo.project;
    if (!project) return "";
    const name = escapeHtml(repo.owner + "/" + repo.name);
    const title = repo.trace ? `<a href="#checks-${index}">${name}</a>` : name;
    const score = project.assessment.score === null ? "Not scored" : project.assessment.score + "/100";
    const rows = project.dimensions.map(area => {
      const value = area.score === null ? area.applicability === "not-applicable" ? "Not applicable" : "Unknown"
        : area.score + "/100";
      const cap = area.score === null ? " · Excluded from score" : area.presenceOnlyCapApplied ? " · Presence cap" : "";
      return `<tr><th scope="row">${escapeHtml(area.label)}<small>Weight ${escapeHtml(String(area.weight))}</small></th>
        <td>${escapeHtml(value + cap)}<small>Observed ${escapeHtml(String(area.coverage.observed))} of ${escapeHtml(String(area.coverage.expected))}</small></td>
        <td>${area.criteria.map(id => escapeHtml(id)).join(", ")}</td></tr>`;
    }).join("");
    const origin = project.origin === "official" ? "Built-in" : "Custom";
    return `<noscript data-policy="${index}"><article data-repo="${index}"><h3>${title} · ${escapeHtml(score)}</h3>
      ${renderMeasurement(project.assessment.measurement)}
      <p>${origin} policy · ${escapeHtml(project.policyId)} ${escapeHtml(project.version)} · Selected by ${escapeHtml(project.selectedBy)}</p>
      <table><thead><tr><th>Area</th><th>Result</th><th>Checks</th></tr></thead><tbody>${rows}</tbody></table></article></noscript>`;
  }).join("");
  return tables ? `<section class="checks" id="policies"><div id="selected-policy"></div><h2>Project policies</h2>
    <p>These scores use project-specific checks. The profile total uses the common profile policy. Compare projects only under the same policy and version.</p>
    ${tables}</section>` : "";
}

function renderChecks(evaluations: readonly RepositoryEvaluation[]): string {
  const links: string[] = [];
  const projects: string[] = [];
  for (const [index, repo] of evaluations.entries()) {
    const trace = repo.trace;
    if (!trace) continue;
    const title = escapeHtml(repo.owner + "/" + repo.name);
    const anchor = "checks-" + index;
    links.push(`<a href="#${anchor}">${title}</a>`);
    const decisions = new Map(trace.decisions.map(item => [item.criterionId, item]));
    const tables: string[] = [];
    for (const dimension of signalDimensions) {
      const assessment = repo.dimensions[dimension]!;
      if (!assessment.criteria.length) continue;
      const rows = assessment.criteria.map(criterion => {
        const decision = decisions.get(criterion.criterionId);
        if (!decision) return "";
        const inputs = decision.observationKeys.map(key => {
          const item = trace.observations[key];
          if (!item) return escapeHtml(key) + " unavailable";
          const description = item.state === "observed"
            ? describeObservation(item.value) + " · " + item.sourceId + " · " + (item.observedAt ?? "time unknown")
            : item.state + " · " + item.reason;
          return `<div><strong>${escapeHtml(key)}</strong> ${escapeHtml(description)}</div>`;
        }).join("");
        const points = criterion.pointsAvailable > 0
          ? `${criterion.pointsAwarded}/${criterion.pointsAvailable} points` : "Not scored";
        return `<tr id="check-${index}-${escapeHtml(criterion.criterionId)}"><th scope="row">${escapeHtml(decision.condition)}<small>${escapeHtml(criterion.criterionId)}</small></th>
          <td><strong>${decisionLabels[decision.status]}</strong> · ${escapeHtml(points)}<small>${escapeHtml(decision.reason)}</small></td>
          <td>${inputs || "No inputs used"}</td></tr>`;
      }).join("");
      const score = assessment.score === null ? "Not scored" : assessment.score + "/100";
      const cap = assessment.presenceOnlyCapApplied ? " · Limited by the presence-only scoring cap" : "";
      tables.push(`<table><caption>${dimensionLabels[dimension]} · ${escapeHtml(score + cap)}</caption>
        <thead><tr><th>Condition</th><th>Result</th><th>Observations</th></tr></thead><tbody>${rows}</tbody></table>`);
    }
    const common = new Set(Object.values(repo.dimensions).flatMap(area => area.criteria.map(check => check.criterionId)));
    for (const decision of trace.decisions) {
      if (common.has(decision.criterionId)) continue;
      tables.push(`<p id="check-${index}-${escapeHtml(decision.criterionId)}">Project only · ${escapeHtml(decision.condition)}
        · ${decisionLabels[decision.status]} · ${escapeHtml(decision.reason)}</p>`);
    }
    projects.push(`<noscript data-detail="${index}"><article data-repo="${index}" id="${anchor}"><h3>${title} · ${escapeHtml(repo.repositoryKind.kind)}</h3>${tables.join("")}
      <a href="#projects">Back to projects</a></article></noscript>`);
  }
  if (!projects.length) return "";
  return `<section class="checks" id="checks"><h2>Project checks</h2>
    <nav aria-label="Reviewed projects">${links.join("")}</nav>${projects.join("")}<div id="selected-checks"></div></section>`;
}

export const reportStyles = `<style>
    :root {
      color-scheme: light dark;
      --bg: #f6f8fb;
      --panel: #ffffff;
      --text: #102030;
      --muted: #5b7083;
      --border: #d8e2ec;
      --accent: #0f8b6c;
      --cell-padding: 0.6rem;
      --rule: 1px solid var(--border);
      --section-space: 1.5rem;
      --control-radius: 0.4rem;
      --quality-width: 12rem;
      --control-text: 0.9rem;
    }
    @media (prefers-color-scheme: dark) {
      :root {
        --bg: #081018;
        --panel: #101923;
        --text: #eef5fb;
        --muted: #96a9ba;
        --border: #26394a;
        --accent: #4ee6a6;
      }
    }
    body {
      margin: 0;
      background: var(--bg);
      color: var(--text);
      font: 15px/1.6 ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    }
    main {
      width: min(960px, calc(100% - 32px));
      margin: 40px auto;
    }
    header, section {
      background: var(--panel);
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 24px;
      margin-bottom: 18px;
    }
    h1, h2, h3, p {
      margin-top: 0;
    }
    .muted {
      color: var(--muted);
    }
    .score {
      font-size: 48px;
      font-weight: 800;
      color: var(--accent);
      line-height: 1;
    }
    .warning {
      border-left: 4px solid var(--accent);
      padding-left: 12px;
      font-weight: 650;
    }
    .grid {
      display: grid;
      gap: 12px;
      grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
    }
    .item {
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 14px;
    }
    .bar {
      height: 8px;
      border-radius: 999px;
      background: rgba(15, 139, 108, 0.18);
      background: color-mix(in srgb, var(--accent), transparent 82%);
      overflow: hidden;
    }
    .fill {
      height: 100%;
      background: var(--accent);
      border-radius: inherit;
    }
    [hidden] { display: none !important; }
    .quality { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, var(--quality-width)), 1fr)); gap: var(--cell-padding); }
    .quality strong { border: var(--rule); border-radius: var(--control-radius); padding: var(--cell-padding); }
    .navigation a[aria-current], .checks tr.selected { border-color: var(--accent); background: var(--bg); text-decoration: underline; }
    #filters label, #filters input, #filters select { min-width: 0; max-width: 100%; box-sizing: border-box; }
    .navigation, #filters { display: flex; flex-wrap: wrap; gap: var(--cell-padding); align-items: end; margin-bottom: var(--section-space); }
    #filters label { display: grid; font-size: var(--control-text); }
    #filters input, #filters select, #filters button, .navigation a, .checks a {
      background: var(--panel); color: var(--text); font: inherit; border: var(--rule);
      border-radius: var(--control-radius); padding: var(--cell-padding);
    }
    .checks a { display: inline-block; max-width: 100%; box-sizing: border-box; }
    .navigation a:hover, #filters button:hover { border-color: var(--accent); cursor: pointer; }
    .checks tr:target { outline: var(--rule); outline-color: var(--accent); }
    .checks { overflow-wrap: anywhere; }
    .checks nav { display: flex; gap: var(--cell-padding); flex-wrap: wrap; }
    .checks a {
      color: var(--text); border: var(--rule); padding: var(--cell-padding);
      border-radius: var(--control-radius); font-size: var(--control-text);
    }
    .checks a:hover, .checks a:focus-visible { border-color: var(--accent); }
    .checks h3 { margin-top: var(--section-space); }
    .checks table { width: 100%; border-collapse: collapse; table-layout: fixed; }
    .checks th, .checks td {
      text-align: left; vertical-align: top; border-bottom: var(--rule); padding: var(--cell-padding);
    }
    .checks caption { text-align: left; margin-top: var(--section-space); font-weight: bold; }
    .checks small { display: block; color: var(--muted); }
    @media (max-width: 42rem) {
      .checks thead { display: none; }
      .checks table, .checks tbody, .checks tr, .checks td, .checks th { display: block; }
      .checks td, .checks th { border: 0; }
      .checks tr { border-bottom: var(--rule); }
    }
    code {
      color: var(--accent);
    }
  </style>`;
