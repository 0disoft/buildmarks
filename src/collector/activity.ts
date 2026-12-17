import { digest } from "../evaluation/digest.js";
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

export interface ResponseCache {
  [key: string]: { at: number; times: number[] };
}

export async function activityList(base: string, now: number, json: (path: string) => Promise<unknown>) {
  const since = new Date(now - 90 * day).toISOString();
  const list = rows(await json(base + "/issues?state=all&sort=updated&direction=desc&per_page=100&since=" + encodeURIComponent(since)));
  return list.map(item => {
    const user = author(item);
    return { user: user ? { id: digest(user.login), bot: user.bot, association: user.association } : null,
      created: Date.parse(String(item.created_at)), updated: Date.parse(String(item.updated_at)),
      number: Number.isSafeInteger(item.number) ? Number(item.number) : 0, pr: !!item.pull_request,
      state: item.state === "closed" || item.state === "open" ? item.state : "unknown",
      comments: typeof item.comments === "number" ? item.comments : null };
  });
}

export async function collectActivity(repo: CollectedGitHubRepository, base: string, now: number,
  json: (path: string) => Promise<unknown>, unavailable: string[],
  list: Awaited<ReturnType<typeof activityList>>, cache: ResponseCache, signal?: AbortSignal) {
  const owner = digest(repo.owner.toLowerCase());
  const excluded = { automation: 0, internal: 0, unknown: 0 };
  const people = new Set<string>();
  const issues = { total: 0, open: 0, checked: 0, responded: 0, longUnanswered: 0 };
  const pulls = { total: 0, open: 0, checked: 0, responded: 0, reviewed: 0 };
  const durations: number[] = [];
  const sampled = { issues: 0, pulls: 0 };
  for (const item of list) {
    const user = item.user;
    if (user?.bot) { excluded.automation++; continue; }
    if (user && (user.id === owner || maintainers.has(user.association))) {
      excluded.internal++;
      continue;
    }
    const created = item.created;
    if (!user || !external.has(user.association) || !Number.isSafeInteger(item.number) || Number(item.number) < 1 ||
        !Number.isFinite(created) || created > now || !["open", "closed"].includes(String(item.state))) {
      excluded.unknown++;
      continue;
    }
    const pr = item.pr;
    const group = pr ? pulls : issues;
    const key = pr ? "pulls" : "issues";
    group.total++;
    if (item.state === "open") group.open++;
    if (pr) people.add(user.id);
    if (sampled[key] >= 5) continue;
    sampled[key]++;
    try {
      const number = item.number;
      const identity = digest([number, item.created, item.updated, item.comments, user.id]);
      async function responses(path: string, field: string) {
        const key = identity + field;
        const saved = cache[key];
        if (saved && saved.at <= now && now - saved.at < 3600000) return saved.times;
        const records = rows(await json(path + "?per_page=100"));
        let incomplete = records.length >= 100;
        const times: number[] = [];
        for (const row of records) {
          const responder = author(row);
          if (!responder) { incomplete = true; continue; }
          if (responder.bot || digest(responder.login) === user!.id) continue;
          if (!maintainers.has(responder.association) && responder.login !== repo.owner.toLowerCase()) {
            if (!external.has(responder.association)) incomplete = true;
            continue;
          }
          const at = Date.parse(String(row[field]));
          if (!Number.isFinite(at) || at < created || at > now) incomplete = true;
          else times.push(at);
        }
        if (incomplete) throw new Error("Incomplete response history");
        cache[key] = { at: now, times };
        return times;
      }
      const replies = item.comments === 0 ? [] : await responses(base + "/issues/" + number + "/comments", "created_at");
      const reviewed = pr ? await responses(base + "/pulls/" + number + "/reviews", "submitted_at") : [];
      group.checked++;
      if (reviewed.length) pulls.reviewed++;
      if (replies.length || reviewed.length) {
        group.responded++;
        if (!pr) durations.push(Math.min(...replies) - created);
      } else if (!pr && item.state === "open" && now - created >= 30 * day) issues.longUnanswered++;
    } catch {
      signal?.throwIfAborted();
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
