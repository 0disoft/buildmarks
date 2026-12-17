# Offline replay and policy comparison

A snapshot records observations. A policy selects checks and dimension weights. A report contains the evaluation produced by that pair at a specific instant. Keep the original snapshot separately. A report cannot reconstruct it.

## Commands

From the checkout, use Bun scripts. After building, replace `bun run` in each command with `node dist/cli/offline.js`. The offline commands read local files and make no GitHub requests.

```sh
bun run evaluate snapshot.json --policy fixtures/example-policy.json --at 2026-05-28T00:00:00Z --out out/custom
bun run verify snapshot.json --report out/custom/buildmarks-report.json
bun run compare-policies snapshot.json --before fixtures/example-policy.json --after other-policy.json --out out/comparison
```

- `evaluate` writes `buildmarks-report.json` and `buildmarks-report.html`. Omit `--policy` for the built-in policy.
- `compare-policies` writes `buildmarks-comparison.json` and `buildmarks-comparison.html`. Omit `--before` for the built-in policy. Supply `--after`. Policies use the current engine's supported criteria. Comparisons do not execute historical engines.
- `verify` reads the original snapshot and a complete report. It writes no files and exits unsuccessfully on mismatch. Use the engine version recorded in the report. Reports from before 1.2 remain readable but have no verification record.
- The default output directory is `out`. Use a separate directory to retain earlier results. The CLI refuses to overwrite its input files. Keep private-local inputs and results outside public repositories.

Replay and comparison use the snapshot's collection time unless overridden with `--at`. An undated snapshot requires an explicit time. Use ISO timestamps with seconds and a timezone, for example `2026-05-28T09:00:00+09:00`. A different time can change history checks even when the observations stay fixed.

## Library

```ts
import { readFile } from "node:fs/promises";
import { parseSnapshot, replaySnapshot, comparePolicies, verifyEvaluation } from "buildmarks";

const snapshot = parseSnapshot(JSON.parse(await readFile("snapshot.json", "utf8")));
const after = JSON.parse(await readFile("fixtures/example-policy.json", "utf8"));
const report = replaySnapshot(snapshot, { policy: after, includeTrace: false });
const verification = verifyEvaluation(snapshot, report);
const comparison = comparePolicies(snapshot, { after });
console.log(verification.ok, comparison.overall);
```

`evaluateSnapshot` retains its current-time fallback for undated inputs. Use `replaySnapshot` for strict offline runs. For an explicit time, pass `now: new Date("2026-05-28T00:00:00Z")`.

## Independent policy checks

With 1.5, `verify` also accepts `--policy` and `--project-policies`. Supply trusted copies to require a match before replaying the report. Without those files, verification uses the embedded policies. See [project policies](project-policies.md). History and policy comparisons still use the common profile scoring contract.

## Reading a comparison

The profile and every evaluated repository have before and after scores. A null delta means either side lacks a score. A measured zero is retained. Inspect the area weights, added and removed checks, points and cap transitions to understand the change. Points belong to each dimension, so their differences need not sum to the profile delta. Repository membership is matched by ID, independently of the displayed sample. Both evaluations omit optional traces.

## Reproduction record

Report v2 adds an optional `reproduction` object. It stores the engine version, evaluation time, display limit, trace setting and SHA-256 digests. Each digest uses UTF-8 JSON with recursively sorted object keys and unchanged array order. The result digest covers the complete report excluding only `reproduction.resultHash`. Verification checks these values and recomputes the result. Regenerating a snapshot can produce new IDs even if the projects look the same.

The hashes check reproducibility. They do not authenticate the author or prove that the observations came from GitHub. Retain trusted originals. Restore a previous package and its saved outputs to roll back.

Validate comparison JSON with `schemas/buildmarks-comparison-v1.schema.json`. Resolve the report, policy and snapshot schemas from the same directory.

## Detailed verification in 1.7

`verifyEvaluation` and `buildmarks verify` require the same engine version. Use `verifyEvaluationDetailed(snapshot, report, expected)` or `buildmarks verify --detailed` to check the snapshot, policy and recorded result hashes before deciding whether replay is supported. The optional expected policies work as in strict verification.

| JSON status | Meaning | CLI exit |
| --- | --- | --- |
| verified | Same engine replay matched | 0 |
| equivalent | A supported 1.6.0 through 1.12.0 report matched replay projected to its original format | 0 |
| integrity-only | Hashes matched but the engine version has no approved replay path | 1 |
| incompatible | Unsupported report schema or methodology | 1 |
| mismatch | Missing record, invalid data, differing inputs, policies or results | 1 |

The CLI prints JSON to stdout on success and stderr on failure. Hashes alone cannot establish who collected or edited the observations. Supply expected policies independently when checking a third-party report.

## Measurement scope

Profile, repository and project assessments can include `measurement` in report v2. Earlier reports can omit it. `observedWeight` measures the fraction of applicable area weight contributing to the score. `excludedWeight` covers applicable areas with no score, listed in `missingDimensions`. Both shares are zero if no area applies. A measured zero contributes its full weight.

For example, a 75% area scoring 100 and an unavailable 25% area yield 100 points with 75% observed weight. The measurement status is provisional. An area can contribute while some checks are missing, so also inspect criterion coverage. The original profile result status is unchanged. A null score always has unavailable measurement status.

## Historical replay fixtures

The compatibility table in `src/evaluation/compatibility.ts` allows explicit engine versions under report v2 and methodology 3.0.0. Delivery observations start in 1.11.0, activity summaries in 1.12.0 and measurement states in 1.13.0. Strict verification continues to require the same engine.

`tests/replay-golden.json` records the original reproduction metadata from each listed commit. Each engine ran `importLegacyProfile` on the first repository of its public example, fixed the snapshot ID to `compatibility`, then called `replaySnapshot` with defaults. Keep these historical hashes fixed when updating current logic.
