# Buildmarks CLI

Use Node.js 22 or later. Install locally with `npm install -D buildmarks@1.19.1` and run `npx buildmarks --help`. From source, use `bun src/cli/buildmarks.ts` instead of `npx buildmarks`.

## First run

```sh
npx buildmarks evaluate --demo
npx buildmarks verify --out out/buildmarks/demo
npx buildmarks init YOUR_USERNAME
npx buildmarks doctor
npx buildmarks refresh
```

The demo evaluates the bundled example and writes a snapshot, SVG card and HTML/JSON reports under the output directory's `demo` subdirectory. Only `collect` and `refresh` contact GitHub.

`init [username]` creates the configuration and a manual, read-only `buildmarks.workflow.example.yml` beside it. Existing files are preserved. Use `--no-workflow` for config alone. To enable the example, review it and copy it to `.github/workflows/buildmarks.yml`. It assumes the config is in the repository root. Adjust the config path for nested projects. Without a configured username the example uses the repository owner. It generates files on the runner without committing or publishing them.

## Settings

Explicit flags take precedence over settings in `buildmarks.config.json` in the working directory, followed by built-in defaults. Use `--config path` to require a specific file. Paths in JSON are relative to the config directory. Paths supplied on the command line are relative to the working directory.

```json
{
  "username": "octocat",
  "output": "out/buildmarks",
  "card": { "layout": "compact", "theme": "auto" },
  "refresh": "incremental",
  "history": false,
  "maxApiRequests": 160
}
```

- Without config, refresh uses `full`. The generated config selects `incremental`. Use `--mode force-refresh` to rebuild the cache. The other overrides are `--username`, `--out`, `--layout compact|detailed` and `--theme auto|light|dark`.
- Collection limits are positive integers. Use `maxRepositoriesScanned`, `maxRepositoriesScored`, `activityWindowDays` and `maxApiRequests`, or their flags `--max-repositories-scanned`, `--max-repositories-scored`, `--activity-window-days` and `--max-api-requests`.
- Optional `policy` and `projectPolicies` point to JSON files. Override with `--policy` and `--project-policies`. Use `historyDirectory` or `--store` for the snapshot archive. Its default is `history` under the output directory.
- Pass credentials explicitly with `--token "$GH_TOKEN"`. The CLI does not read environment tokens automatically. Unknown config keys, including token fields, are rejected. Private collection requires `--private-local`, an explicit token, a separate `--out` and full mode. Keep all private outputs and history outside public repositories.

## Commands

- `doctor [username]` checks local paths, policies, the saved snapshot when present, and estimated uncached request cost. It cannot confirm GitHub access or remaining quota.
- `collect [username]` writes only `buildmarks-snapshot.json`.
- `refresh [username]` saves the snapshot, `buildmarks.svg`, `buildmarks-report.html` and `buildmarks-report.json`. Incremental modes also write `.buildmarks-cache.json`. Set `history` to true or pass `--store directory` to append history after success. Use `--no-history` to skip it. A failed history step leaves the new report intact.
- `evaluate [snapshot]` renders a card and reports. Use `--project id` for a project policy card. For undated snapshots pass `--at` with an ISO timestamp.
- `compare [snapshot] --after file [--before file]` compares explicit policies, defaulting the baseline to the built-in policy. Supports `--at` and the alias `compare-policies`.
- `history [snapshot]` archives a dated snapshot and renders trends. Use `--previous file` for a comparison without archiving.
- `verify [snapshot] [--report file] [--detailed]` replays a report and checks configured policies when provided.

Use `verify --detailed` for [cross-version verification and JSON statuses](offline-replay.md#detailed-verification-in-17). Only verified and equivalent results exit successfully.

Omitted snapshot and report paths refer to the files in the output directory. Failures return a nonzero exit code.

## Explore projects and simulate changes

Open the HTML report locally. Search by owner, name or repository ID. Scope distinguishes featured projects from all evaluated projects. Area and decision filters must match the same check. Select a project or related check to inspect its evidence. Without JavaScript all sections remain readable. The URL retains your filters and selected check. With JavaScript enabled, project checks and policies are displayed on selection. Use `--split-html` with `evaluate` or `refresh` to move these tables to `buildmarks-evidence.html`. Keep both HTML files together. The default remains a single offline report. Refresh with history enabled links to the separate history report.

The overview shows request usage and the latest CI result across repositories with a recorded conclusion. Detail observations older than 24 hours at evaluation time are flagged. Skipped and incomplete measurements are listed by project.

Use `history --maintenance-card 7d` or `30d` to replace the standard history SVG with a maintenance summary. This requires a public history with a complete interval in the selected window. HTML compares resolved and regressed check counts with the previous window when both have intervals. Only intervals wholly inside each window count. Check the actual dates and interval counts before comparing totals. Newly observed projects count appearances, including reappearances. Unanswered issues are a snapshot sample and cannot establish individual issue transitions.

```sh
npx buildmarks simulate --repo github:123 --add ci,tests
```

Replace the ID with the one under the project name. Supply an optional snapshot path after `simulate`, or use the snapshot under `--out`. The command accepts `--at`, `--policy` and `--project-policies`. The JSON on stdout has `simulation: true`, before and after scores, differences and changed checks. It never updates history, the snapshot, the cache or a verification record.

Supported additions are `readme`, `license`, `usageGuide`, `ci`, `tests`, `changelog`, `contributing`, `codeOfConduct`, `securityPolicy`, `releases`, `demoOrDocs`, `packageArtifact` and `examples`. Missing observations cannot be assumed false. Examples require measured file counts. Adding an existing signal has no effect.

The report's optional `improvements` array groups measured failures by repository ID and action. Each delta estimates the common repository score change for one addition. A null delta means scores cannot be compared. Related checks can require several additions, so individual estimates do not add up to the combined change. Ranking uses delta, then the number of newly met checks, then estimated effort. Effort is a heuristic. The existing `gaps` field remains the featured summary.

## Improvement plans

```sh
buildmarks improve before.json --limit 5 --goal maintainability --save plan.json
buildmarks improve before.json --repo github:123 --effort medium --target 85
buildmarks improve after.json --check plan.json --previous before.json --save review.json
```

Keep the original dated snapshot before collecting again. Without a path the command reads the configured snapshot. Output is JSON on stdout. Only `--save` writes a file. Keep private plans and reviews in private storage.

The default limit is five actions (1–50). Effort is a ceiling of low, medium or high. The goal filters by scoring area. A target from 0 to 100 uses the common repository score with `--repo`, otherwise the profile score. The planner rechecks up to 24 leading candidates per step. It recommends a combination without guaranteeing an optimum. Individual estimates refer to the baseline. Use `forecast` for combined results.

Review requires the original snapshot and a later one for the same account and visibility. An observed addition is partial when some linked conditions are still unmet. Missing evidence and private matches are unavailable. The review uses the saved policies, aligns evaluation times and suppresses incomparable deltas when scope changes. Supply revised policies to see their effect separately. Observed changes can include unrelated work. Checksums detect accidental edits and cannot authenticate a plan.

## Report modes and history reuse

`evaluate` and `refresh` accept `--report-mode full|standard|summary|archive`. The default full mode writes `buildmarks-report.json` using report v2. For example, `buildmarks evaluate --demo --report-mode summary` writes `buildmarks-report-summary.json` in the demo folder. HTML and SVG use the full evaluation in every mode. Compact modes leave any earlier full JSON file untouched. Use full mode before verifying a new snapshot.

The library equivalent is `exportReport(report, mode)`. The [lightweight schema](../schemas/buildmarks-export-v1.schema.json) covers three modes.

| Mode | Contents |
| --- | --- |
| standard | Profile, projects, shared criterion definitions, check results and improvements |
| summary | Profile, area assessments, selection, scope and limitations |
| archive | Profile, projects, definitions, check results, policies and source record when available |

Each check stores the zero-based definition index, applicability, observed value, awarded points and available points in that order. Null observations stay null. The archive source record refers to the original full report. Keep snapshots and full reports for independent replay. Compact exports cannot replace snapshots in the history store.

`history --store` maintains a disposable `.history-cache.json` per account and visibility. By default all snapshots are read and hashed. A checksummed `.history-index.json` records collection times, snapshot IDs and hashes. Missing or damaged indexes are rebuilt from the archive. A missing indexed file or a changed hash stops publication.

Use `buildmarks history --store out/history --since 90d` to include only snapshots from the last 90 days through the input timestamp, including both endpoints. With a valid index, older indexed files are skipped. Intervals and maintenance summaries use only the selected points. The archive remains intact. Add `--verify-store` to read and check every file for this account and visibility and regenerate the selected report without cached intervals. Both options require store mode.

Matching adjacent hashes reuse intervals. Engine, methodology or policy changes force recalculation. Keep caches in trusted local storage with the same access restrictions as the input snapshots. A checksum detects accidental damage and does not authenticate the writer.

Library callers can pass the previous cache string to `updateHistory(snapshots, policy, cache)` and save the new `cache` after accepting the `report`. The returned `stats` count evaluations and reused intervals. `analyzeHistory` remains the full calculation.

## Project policies

Use `buildmarks policy list`, `policy init --preset library`, `policy validate`, `policy explain --repo github:123` and `policy diff old.json new.json`. See [project policies](project-policies.md#manage-policies-offline) for shared assignments, strict validation and comparison flags.

## Collection levels

```sh
buildmarks doctor --collection-level standard --max-detail-requests 60
buildmarks refresh octocat --collection-level deep --max-detail-requests 90
```

Use `collectionLevel` and `maxDetailRequests` in config or library options. Collection levels apply to public `collect` and `refresh`. Private-local collection supports only basic mode. Report mode controls JSON output independently.

- `basic` is the default and makes no extra requests.
- `standard` samples up to 20 completed Actions runs and 20 releases per repository. When a changelog is detected, it also checks the latest stable tag against the root CHANGELOG.md file.
- `deep` raises each sample to 100 and counts merged pull requests among up to 100 recently updated closed pull requests.

Extra requests run after basic collection with a separate budget of 60 attempts by default, including retries. Zero disables fresh detail requests. Both phases share the GitHub quota and the collection deadline. Missing data, exhausted budgets and denied access appear as unavailable. Incremental refresh reuses fresh sections independently. See [request planning](#request-planning).

Only completed default-branch push runs with success, failure or timeout count. Two consecutive failures in the sample flag repeated failures across workflows. This describes Actions runs and does not establish that a particular test suite ran. The release summary excludes drafts, separates prereleases and reports intervals between sampled stable publications within 365 days. A tag match is a text check. Assets and publication dates do not prove production deployment.

Full, standard and archive reports include the optional `delivery` object. The analysis is informational. No project loses points for infrequent releases, unavailable workflows or low activity.

## Recurring maintenance reports

```sh
buildmarks refresh octocat --collection-level deep --max-detail-requests 120 --store out/history
```

Run this command in a scheduled workflow and restore the same trusted history directory before each run. Save it after success. Open `buildmarks-history.html` for rolling 7-day and 30-day summaries. See [sampling and limitations](activity-aggregate-methodology.md). The default budget remains 60 extra requests.

## Measurement status

New public detail records provide `measurements` for CI, releases, changelog matching, closed pull requests and activity. Existing snapshots without this field remain readable.

- `observed` means usable measurements and `empty` means a successful query with zero eligible observations.
- `partial` marks incomplete samples. `budget-exhausted` and `rate-limited` distinguish the configured request ceiling from GitHub throttling.
- `not-applicable` means the check was not requested or did not apply. Other failures use `unavailable`.

`sampleSize` is null when no sample was obtained. `lastSuccessAt` refers to a successful observation represented in the record, including a cached one. It is null if no such result is present. `retryable` indicates whether a later collection may help. The collector does not retry indefinitely. Existing `unavailable` messages retain additional reasons.

## Request planning

```sh
buildmarks plan octocat --collection-level deep --max-detail-requests 60
buildmarks refresh octocat --include ci,releases --budget-mode balanced --resume
```

Plan reads the matching local cache without contacting GitHub. It assumes the cached repository sample stays unchanged or uses the scan limit on a cold start. Estimates exclude retries and extra filtered pages. Activity costs assume up to 15 response requests per list. The CLI reports section hits, estimated requests, skipped sections and a recommended scope. Library callers can use `planRefresh(options)`.

Balanced is the default scheduler. It checks CI across projects, releases, activity lists, closed pulls, responses, then changelog matches. Missing and older observations go first within a phase. Use `--include` with a comma-separated subset of `ci,releases,activity,pulls,changelog`. Changelog matching requires releases. The CLI infers standard or deep unless the level is explicit. Library callers should specify the level. Config accepts `include` and `budgetMode`.

`--resume` selects incremental refresh and reuses the last saved cache, including successful sections from a budget-limited run. An interrupted write retains the previous published set. No in-flight network requests are persisted. Run with the same account, authentication context, output directory and collection settings. Use `--mode force-refresh` to ignore the cache.

## Commit review and automation

Run `buildmarks review --base <full-sha> --head <full-sha>` in a repository containing both commits. Add `--policy file` for a trusted local policy or `--fail-on-regression` to exit unsuccessfully on any observed passing check becoming unmet. Review uses the same evaluation time, base project kind and policy on both sides. Git supplies regular file paths and sizes only. Release history, usage instructions and dates are unavailable. Symlinks and submodules are excluded.

For pull requests, use a trusted pinned copy of the Action and keep the checkout on the trusted base revision. Make both commits available locally. Pass `base` and `head` together. Review reads no profile configuration, token or policy files and creates no profile artifacts. It writes the check summary to the job summary before applying `fail-on-regression`.

Profile runs accept an explicit `config` file. Action input values including the existing layout, collection limits and output defaults override config. Use `collection-level`, `max-detail-requests`, `policy`, `project-policies`, `report-mode` and `history` for report runs. Restore the trusted report and history directory before collection for cross-run comparisons.

Use `changed`, `card-changed`, `report-changed` and `history-changed` to select artifacts for publication. A card retains its last publication date when only the generation date changed. Current reports are always saved for verification. Report comparison ignores volatile identifiers, observation times and request counters. History changes include newly archived observations. `coverage` is a fraction from zero to one. `regressions` counts review regressions or those in the latest history interval, defaulting to zero without a comparison. Private-local outputs must remain private.

The workflow generated by `init` includes commented weekly and monthly UTC schedules. Enable one schedule in the caller workflow.

## Public workspaces

Run `buildmarks workspace init` once. Edit `buildmarks.workspace.json` to select at least one source.

```json
{
  "name": "Development",
  "accounts": ["account-a"],
  "organizations": ["organization-a"],
  "repositories": ["account-b/project-one"],
  "exclude": ["account-a/old-project"],
  "accountBudget": 160,
  "totalBudget": 600
}
```

```sh
buildmarks workspace refresh --token "$GH_TOKEN"
buildmarks workspace report
```

The token is optional and only accepted during refresh. Use `--config file` for another configuration and `--out directory` to override the default `out/workspace` beside the configuration. An optional `projectPolicies` path relative to the configuration selects a project policy set. Keep separate output directories for distinct workspaces.

Refresh scans up to 100 eligible repositories per listed owner, ordered by latest push. Explicit repositories extend that sample. To review only named projects, omit accounts and organizations. Exclusions take precedence. Private, archived and forked repositories are excluded. Owners run in configuration order, accounts first. Requests including retries count against both limits. Each owner may use up to 600 requests and the workspace up to 60000. Check source status and failures before comparing runs. A missing observation does not establish deletion.

Open `workspace-report.html` or use the corresponding JSON and project CSV. Project check pass rates count met checks divided by observed applicable checks for each kind and policy hash. Suggestions count projects with a measured improvement opportunity. A last push at least 180 days before collection flags a project for review. This is not a finding of abandonment.

`workspace.json` records run membership and SHA-256 references to public v1 snapshots in `snapshots/`. Remove the `sha256:` prefix and append `.json` to locate a snapshot or its account report in `accounts/`. Use those snapshots with `history --previous` for individual comparisons. The report command verifies the latest references and recalculates offline with the current project policies. Preserve the manifest and snapshots together. Checksums detect accidental corruption but do not authenticate a writer.
