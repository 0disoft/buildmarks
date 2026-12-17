# Migrating to Buildmarks 1.0

Keep the original input, Action pin and artifact directory until you have verified the new output. Version 1 changes the root npm API, scoring rules and successful JSON reports. The Action inputs and image paths stay the same. A workflow pinned to v0 will keep using the old format.

## Convert a local profile

Run these commands in the checkout after installing the locked dependencies.

```sh
bun src/cli/migrate.ts fixtures/example-public-profile.json out-v1.json
bun src/cli/render-report.ts out-v1.json out/v1
bun src/cli/render-card.ts out-v1.json out/v1/card.svg
```

The converter creates a new file exclusively. Its parent must exist. The renderers can also import an unversioned profile directly. A positive v0 `hasReleases` could mean a tag, so migration marks it unavailable. Deferred activity stays deferred. An unknown observation time stays null. Recollect for GitHub IDs and separate release and tag observations.

A report v1 only retains the display selection. The library function `migrateLegacyInput` returns `status: "recollection-required"` for that envelope. The CLI exits unsuccessfully without writing a snapshot. Use the original input or collect again. Keep the original report for historical comparisons.

## Use the library

```ts
import { collectGitHubSnapshot, evaluateSnapshot, renderUserSignalCard } from "buildmarks";

const snapshot = await collectGitHubSnapshot({ username: "octocat" });
const report = evaluateSnapshot(snapshot, { maxRepositories: 3 });
const svg = renderUserSignalCard(report);
```

Save the snapshot separately if you need the observations. The Action writes rendered artifacts only. The optional collector policy controls GitHub request limits. The profile evaluation policy selects criteria and positive weights for the six supported dimensions. Give modified policies a unique ID and version. Unknown checks and unsupported profile dimensions are rejected. For custom project areas in 1.5 see [project policies](project-policies.md). Starting in 1.1, suggestions follow the selected criteria and only include observed, actionable failures.

| Previous API or field | Version 1 |
| --- | --- |
| collectPublicGitHubProfile + normalizePublicGitHubProfile | collectGitHubSnapshot |
| ProfileInput | importLegacyProfile, then ObservationSnapshot |
| scoreUserProfile / createStaticReport | evaluateSnapshot |
| profile.overall | profile.assessment.score |
| profile.dimensions[key] | profile.dimensions[key].score |
| repositories / profile.topRepos | evaluations and views.featuredRepositoryIds |
| evidenceLedger | evaluations[i].evidence |
| renderUserSignalCard(profile) | renderUserSignalCard(report) |

A score of zero is measured. A null score is unavailable or inapplicable. Inspect applicability and coverage before displaying it. An unavailable profile has a null signal type. Resolve evidence IDs inside the matching snapshot. IDs are opaque. GitHub public repositories retain their numeric ID across renames. Imported local profiles use owner and name, so renames need manual reconciliation. Private IDs are random per snapshot and must never be used to join private histories. Keep private-local snapshots, reports and cards outside public repositories.

Use the JSON Schema 2020-12 files in `schemas/`. Load the policy and snapshot schemas alongside the report schema to resolve relative references. Report v2 describes successful output. A failed initial GitHub refresh can produce a separate error document with `ok: false`. A failed refresh preserves existing artifacts.

## Roll back

Restore the v0.6.0 package and Action pin and point readers back to the preserved v0 output. The optional `buildmarks/legacy` import exposes the previous API shape on the current engine for staged source migration. Pin v0.6.0 for the original scoring behavior. There is no lossless conversion from a report to its original inputs.
