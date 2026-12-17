# Project policies

Buildmarks 1.5 keeps the six common profile areas and adds an independent project assessment to each evaluated repository under the standard profile policy. Project scores never enter the profile average, persona, history delta or cross-policy comparison. Use the same policy ID, version, hash and scoring methodology when comparing two project scores.

## Try the example

Run these commands from the checkout. Use a new filename for migration, which refuses to replace an existing file. The example rules refer to the local ID derived from the fixture's owner and name. For a GitHub snapshot, copy the actual repository ID from `repositories[].id`.

```sh
bun src/cli/migrate.ts fixtures/example-public-profile.json project-snapshot.json
bun run evaluate project-snapshot.json --project-policies fixtures/example-project-policies.json --project 'local:["example-builder","usable-toolkit"]' --out out/project
bun run verify project-snapshot.json --report out/project/buildmarks-report.json --project-policies fixtures/example-project-policies.json
```

The output contains `buildmarks-report.html`, `buildmarks-report.json` and, when requested with `--project`, `buildmarks-project.svg`. Only the requested artifacts are updated. A failed assignment or invalid policy leaves previous files in place. To return to built-in selection, omit the project policy file and evaluate again.

## Selection

The most specific assignment wins. Use `byRepository` for a snapshot ID, then `byKind` for a detected or declared kind. The default mapping applies if neither is present.

| Kind | Default policy | What it checks |
| --- | --- | --- |
| library | library | Tests, examples and distribution |
| cli | cli | Setup, distribution and installation examples |
| application | web-application | Setup, tests and maintenance guidance |
| documentation | documentation | Getting started, examples and reader guidance |
| general, experiment, monorepo | general | Setup, examples and continuity |
| Explicit assignment | developer-tool | Setup, test automation, updates and support |

The collector cannot reliably infer whether a command line project is a developer tool or whether every application is a web service. Override these defaults for the project. No new GitHub requests are required. The checks describe observed files and signals, not whether an installation, deployment or test run succeeded.

## Define a policy

The [example file](../fixtures/example-project-policies.json) follows the [project policy schema](../schemas/buildmarks-project-policies-v1.schema.json). A set can contain up to 32 custom policies. Choose a unique ID, a version and 1–16 named dimensions. Use a new version whenever a definition changes. Weights are positive relative values up to 1. Each area lists criterion IDs from [the scoring rules](../src/scoring/methodology-v2.ts). Check aliases that measure the same thing cannot count twice within one policy. Arbitrary expressions and executable plugins are unsupported.

A minimal assignment to a built-in policy looks like this.

```json
{
  "schemaVersion": "buildmarks-project-policies/v1",
  "byKind": { "cli": "developer-tool" }
}
```

The engine reuses existing criterion points, applicability, minimum coverage and the presence-only score cap. Unavailable values are excluded from measured points. An area below the coverage threshold has a null score. The overall score normalizes weights over scored areas and requires sufficient total coverage. Read the counts beside the score. A high score with an unknown release check does not confirm a release.

Custom profile policies enable project scoring when a project set is supplied. Shared criteria reuse profile decisions. Project-only checks run against the same observations and evaluation time without changing profile scores or traces.

## Reproduce a result

```ts
import { replaySnapshot, verifyEvaluation, renderProjectPolicyCard } from "buildmarks";

const report = replaySnapshot(snapshot, { projectPolicies });
const match = verifyEvaluation(snapshot, report, { projectPolicies });
const repo = report.evaluations.find(item => item.id === "github:123");
if (match.ok && repo?.project) {
  const svg = renderProjectPolicyCard(repo);
}
```

The same `projectPolicies` option works with `evaluateSnapshot` and `refreshGitHub`. A changed project policy set preserves fresh public observations and shared checks. History intervals are recalculated. Report v2 retains the set in `projectPolicies` and the resolved assessment in `evaluations[].project`. The project policy hash identifies a single definition. The reproduction record hashes the complete assignment set. Only checks included in the profile policy have profile traces.

To verify independently, use the original snapshot and separately trusted policy files. Pass `--policy` to bind the common profile policy as well. The verifier checks the supplied files and recomputes the report with the recorded time, settings and same engine version. Comparing hashes and replaying results cannot establish authorship or the truth of the original GitHub observations.

The default configuration contains only the schema version. Configurations, including unused policy definitions, are embedded in the report. Do not put credentials, private names or sensitive text in labels or IDs. Private aliases are snapshot-local. Do not publish private-local artifacts.

## Manage policies offline

```sh
buildmarks policy list
buildmarks policy init --preset library
buildmarks policy validate --snapshot snapshot.json
buildmarks policy explain --snapshot snapshot.json --repo github:123
buildmarks policy diff old.json new.json
buildmarks compare snapshot.json --before-projects old.json --after-projects new.json
buildmarks history snapshot.json --store history --project-policies buildmarks.project-policies.json
```

Init creates an editable copy of a built-in preset and refuses to replace an existing file. Policy commands use the configured project policy file or `buildmarks.project-policies.json`. To apply it to normal evaluation set `projectPolicies` in config or pass `--project-policies`. Without a snapshot, validate checks definitions and references only.

Supply `--assignments map.json` or config key `assignments` alongside the policy file. The file contains a JSON object like `{"github:123":"cli"}`. These assignments override matching inline repository keys. The merged set is recorded for replay. Unknown repository IDs fail by default. Set `ignoreMissingRepositories` to true in a reusable policy set to allow absent repositories across accounts or history dates. Unknown policy names still fail.

For library comparisons pass `beforeProjects` and `afterProjects` to `comparePolicies`. For history pass a project set as the third argument of `analyzeHistory` or fourth argument of `updateHistory`. History applies one set across all dates. Area deltas require matching policy hashes, project kinds, observed and expected counts, and numeric scores. Changes to policy definitions can be inspected through added and removed criteria, versions and hashes.
