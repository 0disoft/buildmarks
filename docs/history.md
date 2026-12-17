# Project history

Use dated snapshots saved by the library. The history command reads local files and does not call GitHub. A report alone cannot reconstruct the original observations.

## Record and compare

Save each collection under a new filename. This example uses the public collector and refuses to overwrite an existing file.

```ts
import { collectGitHubSnapshot } from "buildmarks";
import { writeFile } from "node:fs/promises";

const snapshot = await collectGitHubSnapshot({ username: "octocat" });
await writeFile(snapshot.snapshotId + ".json", JSON.stringify(snapshot), { flag: "wx" });
```

Replace the filenames below with your dated snapshots. Choose a persistent archive directory outside your checkout for ongoing use.

```sh
bun run history first.json --store ../buildmarks-history --out out/history
bun run history second.json --store ../buildmarks-history --out out/history
bun run history second.json --previous first.json --policy fixtures/example-policy.json --out out/pair
```

The first two runs record a baseline and then append a later observation. The third compares just the two files without changing the archive. After building, use `node dist/cli/offline.js history` with the same arguments.

Each run produces `buildmarks-history.html`, `buildmarks-history.json` and `buildmarks-history.svg`. The HTML lists all consecutive intervals, newest first. The card summarizes the latest one. Validate JSON with `schemas/buildmarks-history-v1.schema.json` alongside the policy schema. A single snapshot gives a baseline with no changes.

## Reading the results

- Each point shows the full sample scored at collection time, including collection misses. Changes in sample membership can change this score.
- Each interval uses one policy for both snapshots. The earlier snapshot is evaluated again at the later time to isolate the effect of time. The interval score compares this aligned baseline with the new data. It can differ from subtracting two point scores.
- Only matched public projects with comparable scores, unchanged project kind and unchanged check coverage and applicability enter the interval score. Unavailable scores stay null. Missing projects can reflect access, collection failures, archive status or scan limits.
- The check counts include all matched public projects. Only confirmed false-to-true and true-to-false changes count as resolved or regressed. One change can affect several checks. If a condition would expire but is renewed, it is marked as maintained. Time changes, changed evidence coverage and newly applicable checks are separate.
- GitHub IDs survive renames. Local imports use owner and name, so a rename looks like a change in membership. Private aliases cannot be joined across dates. Private projects can affect full sample scores but never enter interval comparisons.

## Storage and recovery

Archives are partitioned by visibility and a hash of the normalized account name. The archive contains complete input snapshots. Keep it private. The hash is not encryption. Private-local history requires an explicit output directory. Give each account and visibility a separate output directory because the three rendered filenames are fixed.

A repeated latest snapshot regenerates the reports. An older or conflicting snapshot, invalid entry or duplicate ID stops the run. Use a separate archive for backfills. Reuse the latest snapshot with a different policy to recalculate the full series. Keep the previous output directory if you need both reports.

For rollback, stop using the history command and render a single snapshot with `bun run evaluate`. Leave the archive intact. To recover a damaged archive, rebuild a separate directory from trusted original snapshots in chronological order.

## Library

```ts
import { analyzeHistory, renderHistoryCard, renderHistoryHtml } from "buildmarks";

const report = analyzeHistory([firstSnapshot, secondSnapshot]);
const html = renderHistoryHtml(report);
const card = renderHistoryCard(report, { theme: "auto" });
```

The library sorts its input by collection instant without modifying the array. All timestamps need a timezone. Only one account and visibility are allowed per series. Pass an evaluation policy as the second argument to override the default.
