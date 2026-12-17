import type { CollectedGitHubRepository } from "../shared/types.js";

const day = 86400000;
const maintainers = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);
const external = new Set(["NONE", "CONTRIBUTOR", "FIRST_TIMER", "FIRST_TIME_CONTRIBUTOR"]);
type Row = Record<string, unknown>;

function rows(value: unknown): Row[] {
  if (!Array.isArray(value) || value.some(item => !item || typeof item !== "object" || Array.isArray(item))) {
    throw new Error("Invalid public activity");
  }
  return value;
}

function author(row: Row) {
  const user = row.user as { login?: string; type?: string } | null;
  if (!user || typeof user.login !== "string" || !user.login) return;
  const login = user.login.toLowerCase();
  const bot = user.type === "Bot" || login.endsWith("[bot]") || ["dependabot", "renovate", "greenkeeper"].includes(login);
  return { login, bot, association: String(row.author_association) };
}

function median(values: number[]) {
  if (!values.length) return null;
  values.sort((a, b) => a - b);
  const middle = Math.floor(values.length / 2);
  return Math.round((values[middle]! + values[Math.floor((values.length - 1) / 2)]!) / 2 / 60000);
}

export async function collectActivity(repo: CollectedGitHubRepository, base: string, now: number,
  json: (path: string) => Promise<unknown>, unavailable: string[]) {
  const since = new Date(now - 90 * day).toISOString();
  const list = rows(await json(base + "/issues?state=all&sort=updated&direction=desc&per_page=100&since=" + encodeURIComponent(since)));
  const excluded = { automation: 0, internal: 0, unknown: 0 };
  const people = new Set<string>();
  const issues = { total: 0, open: 0, checked: 0, responded: 0, longUnanswered: 0 };
  const pulls = { total: 0, open: 0, checked: 0, responded: 0, reviewed: 0 };
  const durations: number[] = [];
  const sampled = { issues: 0, pulls: 0 };
  for (const item of list) {
    const user = author(item);
    if (user?.bot) { excluded.automation++; continue; }
    if (user && (user.login === repo.owner.toLowerCase() || maintainers.has(user.association))) {
      excluded.internal++;
      continue;
    }
    const created = Date.parse(String(item.created_at));
    if (!user || !external.has(user.association) || !Number.isSafeInteger(item.number) || Number(item.number) < 1 ||
        !Number.isFinite(created) || created > now || !["open", "closed"].includes(String(item.state))) {
      excluded.unknown++;
      continue;
    }
    const pr = !!item.pull_request;
    const group = pr ? pulls : issues;
    const key = pr ? "pulls" : "issues";
    group.total++;
    if (item.state === "open") group.open++;
    if (pr) people.add(user.login);
    if (sampled[key] >= 5) continue;
    sampled[key]++;
    try {
      const comments = item.comments === 0 ? [] : rows(await json(base + "/issues/" + item.number + "/comments?per_page=100"));
      const reviews = pr ? rows(await json(base + "/pulls/" + item.number + "/reviews?per_page=100")) : [];
      let incomplete = comments.length >= 100 || reviews.length >= 100;
      function responses(records: Row[], field: string) {
        const times: number[] = [];
        for (const row of records) {
          const responder = author(row);
          if (!responder) { incomplete = true; continue; }
          if (responder.bot || responder.login === user!.login) continue;
          if (!maintainers.has(responder.association) && responder.login !== repo.owner.toLowerCase()) {
            if (!external.has(responder.association)) incomplete = true;
            continue;
          }
          const at = Date.parse(String(row[field]));
          if (!Number.isFinite(at) || at < created || at > now) incomplete = true;
          else times.push(at);
        }
        return times;
      }
      const replies = responses(comments, "created_at");
      const reviewed = responses(reviews, "submitted_at");
      if (incomplete) throw new Error("Incomplete response history");
      group.checked++;
      if (reviewed.length) pulls.reviewed++;
      if (replies.length || reviewed.length) {
        group.responded++;
        if (!pr) durations.push(Math.min(...replies) - created);
      } else if (!pr && item.state === "open" && now - created >= 30 * day) issues.longUnanswered++;
    } catch {
      if (!unavailable.includes(key + ": incomplete responses")) unavailable.push(key + ": incomplete responses");
    }
  }
  return { windowDays: 90, sampledItems: list.length, sampleLimited: list.length >= 100, excluded,
    issues: { ...issues, medianFirstResponseMinutes: median(durations),
      responseRate: issues.checked ? issues.responded / issues.checked : null },
    pulls: { ...pulls, externalContributors: people.size, contributionGuide: repo.files.hasContributing,
      responseRate: pulls.checked ? pulls.responded / pulls.checked : null } };
}

export type ActivitySummary = Awaited<ReturnType<typeof collectActivity>>;
