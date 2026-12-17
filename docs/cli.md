# Buildmarks CLI

Use Node.js 22 or later. Install locally with `npm install -D buildmarks@1.7.0` and run `npx buildmarks --help`. From source, use `bun src/cli/buildmarks.ts` instead of `npx buildmarks`.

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
