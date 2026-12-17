# Incremental public refresh

Use `refreshGitHub` for repeat collection. The library takes an optional opaque cache string and returns a replacement. Storage is caller-owned. There is no hosted cache or telemetry.

```ts
import { refreshGitHub } from "buildmarks";

const first = await refreshGitHub({ username: "octocat" });
const next = await refreshGitHub({ username: "octocat", cache: first.cache });
console.log(next.stats);
```

A new response includes a snapshot, evaluation report, cache and counters. Save the cache only after accepting the result. The optional `policy` controls GitHub limits and `evaluationPolicy` controls scoring. Set `forceRefresh: true` to bypass previous observations and scores. For private-local work, use the original full collector and a separate directory.

## CLI and Action

Run `bun run refresh octocat out/card.svg out/report --incremental` or use the bundled `node dist/cli/render-github-artifacts.js` with the same arguments. Repeat with `--force-refresh` for a fresh collection that also updates the cache. The original numeric limits, token and layout arguments still apply.

With an Action revision containing 1.4, set `generate-report: "true"` and `refresh-mode: incremental`. The supported modes are `full` (default), `incremental` and `force-refresh`. Fresh runners need the caller to restore and save `<report-output>/.buildmarks-cache.json`. Use a trusted cache dedicated to the account, workflow and permission context. Never restore artifacts from untrusted pull requests. The Action does not upload or commit anything.

The refresh CLI publishes the SVG, HTML, report JSON, snapshot and cache as a locked set. If a refresh fails, existing files are retained. The first failed run may create fallback artifacts. A partial run can still publish when the normal coverage checks pass. Only successfully collected complete trees can be reused. Keep snapshots you need for history in the history archive before the next refresh replaces the latest snapshot.

## Freshness

| Input | Reuse rule |
| --- | --- |
| Public list and owner total | Read the current list every time. Owner total is requested only with a token. |
| Community files, README guidance and tree summary | At most 24 hours, controlled by `repositoryFileSignalsTtlSeconds`. Invalidate on owner, name, branch, push timestamp or homepage changes. |
| Releases and tags | At most 6 hours, controlled by `profileReportTtlSeconds`. Invalidate on owner, name, branch, push timestamp or update timestamp changes. Retry missing responses. |
| Criteria | Recompute when a referenced value or availability changes. Recheck activity and age when a date boundary is crossed. A kind change invalidates every check for the repository. |
| Area scores | Reuse a repository area only if all selected criteria are reusable. Reuse a profile area only when the full membership and its area inputs match. |

An observation retains its original time. Hits do not extend expiry. The report discloses earlier observation times. Changes invisible in list metadata can remain undetected until expiry. Force a refresh when immediate confirmation matters. There is no silent fallback to expired results after a failed API request.

The existing request budget, cancellation, retry and rate-limit rules apply. Complete hits require no detail calls. The collector then prioritizes missing detail groups before expired ones and restores list order before evaluation. `requests` includes retries. `fileHits` and `releaseHits` count reused repository groups. `reusedCriteria` counts retained decisions including inapplicable criteria. `reusedDimensions` counts retained project area summaries.

## Storage and recovery

The storage-neutral logical key shapes are `profile-report:v1:{username}:{policyHash}` and `repo-file-signals:v1:{owner}/{repo}:{defaultBranch}:{policyHash}`. The local implementation uses one checksummed JSON document with an account and configuration digest and entries indexed by GitHub ID. Its internal layout is disposable. A different collection format, collector policy, response limits, account or authenticated versus anonymous mode causes a full refresh. Engine or profile policy changes invalidate scoring reuse while retaining fresh observations. Project policy changes only require new project assessment. Presentation settings do not enter either key. Cards and HTML are rendered from the current result each time. Invalid JSON, a checksum mismatch or a backward clock also bypasses reuse.

The cache excludes private tokens, authorization headers, raw README text and tree listings. It contains public observations and scoring summaries. A checksum detects accidental corruption and does not authenticate a cache. Switching between credentials with different permissions requires a dedicated cache or a forced refresh. Keep the cache outside public artifacts and only use trusted local input. Switching to full mode ignores the file without deleting it. Existing report, snapshot and history formats remain readable.

## Detailed collection in 1.14

Freshness limits are 10 minutes for CI, 6 hours for release samples, 30 minutes for issue and closed PR lists, and 1 hour for individual comment and review results. A changed revision or release tag invalidates a changelog match. A smaller page can serve a larger requested sample only when the earlier result was complete. The cache contains public metadata, hashed participant identifiers and response times. Keep it local and trusted.

`observedTimes` records section observation times. `included` indicates an explicit selection. A missing section can be retried without discarding successful siblings. The cache hit count covers completely reused repositories.
