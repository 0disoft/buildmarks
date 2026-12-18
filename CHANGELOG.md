# Changelog

All notable Buildmarks changes are recorded here.

Buildmarks follows practical v0 release notes rather than a strict semver promise. The public contract still stays conservative: public-only GitHub data, inspectable scoring, no developer ranking, and backend-free profile README artifacts first.

## Unreleased

## v1.19.1 - 2026-12-18

- Preserve collection diagnostics, enforce detail deadlines and keep workspace reports intact on collection failure.
- Correct release cache limits, changelog request estimates and maintenance comparisons.
- Detect HTML navigation changes, protect history outputs and validate offline policy arguments.
- Reuse unchanged planning trials and share local card output handling.

## v1.19.0 - 2026-12-18

- Collect public repositories across user accounts, organizations and explicit project lists with separate owner and workspace budgets.
- Group project checks by repository kind and policy. Export coverage, maintenance candidates and suggested actions to offline reports.
- Archive references to ordinary GitHub snapshots and report changes in sample membership separately.

## v1.18.0 - 2026-12-18

- Share profile collection settings and execution between the CLI and composite Action.
- Compare local Git trees with `review` and publish check changes in the Actions step summary.
- Skip unchanged card writes and expose publication flags, coverage and regression counts.

## v1.17.0 - 2026-12-18

- Include project-only checks and separate common and project estimates in suggestions.
- Add offline improvement plans with effort, area, target and task limits. Recalculate the combined forecast after each selection.
- Compare saved plans with later observations and separate time, coverage and policy changes. Preserve detailed replay through 1.16.0.

## v1.16.0 - 2026-12-18

- Add report tabs, URL filters, collection quality summaries and project details loaded on selection.
- Keep static tables for offline reading and support a separate evidence page with `--split-html`.
- Separate the latest collaboration sample from period changes and offer 7-day and 30-day maintenance cards.

## v1.15.0 - 2026-12-18

- Reuse unchanged checks and profile dimensions when simulating additions.
- Skip full report generation for simulations and history.
- Index archived snapshots and support inclusive history windows with `--since 90d` and complete archive checks with `--verify-store`.

## v1.14.0 - 2026-12-18

- Schedule CI and releases across all repositories before activity lists, pull requests, responses and changelogs.
- Reuse fresh sections and response observations independently, retaining original timestamps.
- Add offline planning, section selection and incremental resume from the last saved cache.

## v1.13.0 - 2026-12-18

- Validate delivery records, repository identity, sample counts, response rates, timestamps and request budgets before evaluation.
- Add optional structured measurement states to public delivery records. Keep the existing unavailable reasons and scoring rules.
- Centralize replay compatibility and check historical result hashes for 1.6.0 through 1.12.0.

## v1.12.0 - 2026-12-18

- Add bounded public issue and PR response samples to deep collection without changing scores.
- Show 7-day and 30-day maintenance summaries in public history JSON and HTML.
- Extend detailed replay to 1.11.0 reports.

## v1.11.0 - 2026-12-18

- Add opt-in public Actions, release and pull request observations with a separate detail budget and five-minute incremental reuse.
- Show unavailable observations and additional request counts in static reports. Preserve basic collection and scoring defaults.
- Support detailed verification of 1.10.0 reports.

## v1.10.0 - 2026-12-18

- Evaluate project-only checks independently of restricted profile policies.
- Compare project areas and policy versions in history and policy reports. Suppress deltas across policy or kind changes.
- Add offline policy management, separate repository assignments and opt-in handling of missing repository IDs.
- Extend detailed replay to 1.9.0 reports.

## v1.9.0 - 2026-12-18

- Reuse verified history intervals and the last evaluation on append. Keep snapshot files and history v1 unchanged.
- Add standard, summary and archive JSON exports alongside the default full report v2 format.
- Keep fresh public observations across scoring policy changes and reuse shared checks when only project policies change.
- Support detailed replay of 1.8.0 reports.

## v1.8.0 - 2026-12-18

- Explore all evaluated projects in static reports. Filter by name, scope, kind, area and decision, and jump to individual checks.
- Group improvements by repository and action. Estimate repository score changes with the active policy.
- Preview combined additions offline with `simulate`. Keep simulations separate from reports and history.
- Extend detailed verification to 1.7.0 reports.

## v1.7.0 - 2026-12-18

- Show the share of applicable weight used for profile, repository and project scores. Preserve scoring rules and the report v2 envelope.
- Add detailed verification with replay support for 1.6.0 reports. Keep strict verification as the default.
- Render evaluation records directly and isolate legacy snapshot conversion.

## v1.6.0 - 2026-12-18

- Add the Node.js 22+ `buildmarks` command for setup, diagnostics, snapshot collection, refresh, offline evaluation, comparison, history and verification.
- Read shared settings from `buildmarks.config.json` with explicit CLI overrides. Include an offline demo and a manual workflow template.
- Preserve existing Bun scripts, GitHub Action inputs and library exports.

## v1.5.0 - 2026-12-18

- Add built-in project policies, per-kind and per-repository overrides and custom weighted areas. Keep the common profile score independent.
- Include policy sources, hashes, area results and criterion references in report v2. Add project-specific HTML sections and optional SVG cards.
- Allow verification against external profile and project policies. Replay still requires the matching engine version.

## v1.4.0 - 2026-12-18

- Add opt-in incremental public collection and forced refresh to the library, artifact CLI and composite Action.
- Preserve observation timestamps, revisit date thresholds and reuse unaffected checks and dimension aggregates.
- Publish snapshots with the refreshed report and keep the local cache separate from versioned artifacts. Private-local collection remains full-only.

## v1.3.0 - 2026-12-18

- Compare dated snapshots under one policy, matching public GitHub IDs across renames.
- Separate project changes from time effects, sample changes, coverage and applicability. Never join private aliases.
- Add append-only local history, a JSON contract, a static HTML timeline and an SVG card for the latest interval.

## v1.2.0 - 2026-12-18

- Replay saved snapshots and compare two evaluation policies offline at one fixed time.
- Record SHA-256 hashes of the snapshot, policy and evaluation result in report v2. Verify saved reports by recomputing the evaluation.
- Add JSON and HTML policy comparisons with per-project score changes, changed checks, weights and cap transitions. Scoring rules remain at 3.0.0.

## v1.1.0 - 2026-12-18

- Add optional per-project decision traces to report v2 and a complete HTML review for all evaluated projects.
- Link suggestions to failed criteria under the selected policy. Skip unavailable and excluded checks.
- Preserve positive card highlights and scoring rules 3.0.0. Use `includeTrace: false` for compact library output.

## v1.0.0 - 2026-12-18

- Replace the root scoring API with validated snapshots, versioned policies and report v2.
- Preserve all reviewed repositories, reference the display selection by ID and keep unavailable scores null.
- Separate GitHub releases from tags. Use public repository IDs and snapshot-local private aliases.
- See [migration and rollback](docs/migration-v1.md) before changing an existing workflow.

## v0.6.0 - 2026-10-23

- Add 30 playful profile personas and Balanced Builder, with distinct vector emblems and descriptions selected from available area scores.
- Simplify the default profile card around a large score, persona and emblem, with compact project names and icon-led footer details; retain the detailed six-area layout.
- Show analyzed repositories out of all owned public and private repositories when the complete count is available, such as `2 of 138`; retain the analyzed count alone when the total is unknown.
- Collect optional account totals from matching owner metadata without adding private repository details to public-only scoring.
- Preserve completed repository analysis when the GitHub request budget is exhausted and report omitted work.
- Reduce repository-kind and file-presence false positives from unrelated package files, example paths and directories named like files.

## v0.5.0 - 2026-10-22

- Count each case-insensitive owner/name identity once across imported profiles, scoring and GitHub pagination; reject conflicting observations instead of silently choosing one.
- Treat unavailable or malformed repository trees as missing evidence rather than complete empty repositories.
- Reserve output paths before collection and retain cross-process locks through publication and recovery so overlapping refreshes cannot overwrite newer results.
- Bound shared GitHub request concurrency, queued work, response bytes, tree entries and total collection time; cancel sibling requests and release response readers on failure.
- Keep retries limited to idempotent GitHub reads, preserve original failure causes, and expose optional cleanup diagnostics without hiding publication or recovery failures.
- Snapshot caller-owned policy and observation data, centralize policy constants, and reuse profile assessments and indexed selections without changing ordering.
- Compare coverage thresholds before display rounding, validate collection counts, and avoid rewarding invalid codebase metrics or selecting gaps from another owner's same-named repository.
- Replay saved profile timestamps consistently and support optional evaluation time, caller cancellation and request timing dependencies.
- Stop immediately on rate limits, preserve existing output on cancellation, and inject filesystem and ID-generation dependencies while cleaning only owned temporary and backup files.
- Pin the internal Bun setup step to a full-length commit SHA so the Action keeps working in repositories that require SHA-pinned Actions.

## v0.4.0 - 2026-10-01

- Make a readable 420-pixel profile card the default, showing two representative projects and up to three observed details.
- Select display examples by type-relevant criteria and project-kind diversity without changing scoring or report schemas.
- Preserve six vector covers, themes, checked percentage, generation date, early-result notices and private scope disclosures.
- Keep the previous six-area card through renderer layout options, CLI --layout detailed and Action card-layout input.
- Replace private representative names with numbered labels and retain honest empty and unavailable states.

## v0.3.2 - 2026-10-01

- Preserve existing GitHub cards and reports on network failures, rate limits and other failed refreshes.
- Stage combined output sets before replacement and restore previous files on caught publication failures.
- Keep request deadlines and batch cancellation active through JSON and text body consumption.

## v0.3.1 - 2026-10-01

- Describe combined evidence as observed presence without claiming workflow, release-note or documentation content validation.
- Classify SVG highlights by stable criterion IDs so wording changes do not change their categories.
- Synchronize the scoring and package guides with the current card and package behavior.

## v0.3.0 - 2026-10-01

- Give profile cards six vector covers based on the existing project type, with matching light, dark and automatic themes.
- Show numeric project-area scores and correctly scaled bars in a shared layout; keep tier descriptions in reports and accessible SVG descriptions.
- Label unobserved and irrelevant profile areas as `Not checked` and `Doesn't apply` without turning them into zero scores.
- Preserve data scope, checked percentage, early-result notices, readable no-score fallbacks and XML-safe text.
- Include six explicitly marked sample type cards and document their generation and display size. Scoring rules and report schemas are unchanged.

## v0.2.2 - 2026-10-01

- Fail SVG/report and report-only GitHub generation when collected evidence is insufficient; preserve existing output files instead of replacing them with an unavailable result.
- Write readable fallback files for an insufficient first generation, with the same privacy-safe failure summary as the card-only command.
- Keep public repository pagination at a fixed page size so filtering forked and archived repositories cannot duplicate repositories or distort profile scores.

## v0.2.1 - 2026-07-16

- Keep the actual tier visible when Buildmarks checked at least 85% of the relevant project details and repository collection.
- Reserve the internal early-result state for genuinely thin reviews instead of treating every missing detail as a reason to hide the tier.
- Remove stiff wording from cards and HTML reports; show the checked percentage in plain language.
- Rename visible public/private scope labels to `Public GitHub projects` and `Public + Private Projects` while keeping existing JSON field names for compatibility.
- Update scoring rules to `2.0.1`.

## v0.2.0 - 2026-07-16

- Introduce scoring rules `2.0.0` while keeping the static report format at `version: 1` and identifying it as `buildmarks-report/v1`.
- Match project checks to declared or conservatively detected repository kinds, leaving irrelevant areas out instead of counting them as failures.
- Keep missing GitHub details out of the score instead of silently counting them as failures.
- Cap file-presence-only results at 40 until independent project details reinforce one another.
- Calculate profile results from every eligible repository that was successfully reviewed, using the repository limit only for a kind-stratified display sample.
- Keep a complete criterion-to-detail ledger in JSON reports while showing a short, readable set of highlights on cards.
- Replace repetitive jargon in cards, reports, and public documentation with reader-first descriptions of what Buildmarks found and what a project could improve.
- Publish the additive report contract in `schemas/buildmarks-report-v1.schema.json`.

## v0.1.25 - 2026-07-16

- Accept the current GitHub Community Profile API documentation URL string shape without dropping otherwise valid repositories.
- Classify community profile validation failures under the privacy-safe `community_profile` operation diagnostic.

## v0.1.24 - 2026-07-16

- Preserve an existing healthy SVG when GitHub did not return enough project information instead of replacing it with a fallback card.
- Fail the GitHub card command when too much project information is missing so caller workflows can retry or choose a safe fallback path.
- Report privacy-safe repository collection failure summaries by error code, operation, status, and count.

## v0.1.23 - 2026-07-12

- Redact private repository identifiers from fatal private-local collection errors while preserving stable error metadata.
- Exclude forked and archived repositories before detail collection so they cannot consume scan and request budgets.
- Emit NodeNext-compatible declaration imports from the public package entrypoint.

## v0.1.22 - 2026-07-11

- Write generated SVG, HTML, and JSON files through flushed same-directory temporary files before atomically replacing each destination.
- Remove owned temporary files after failed replacements while preserving existing destination content.

## v0.1.21 - 2026-07-11

- Enforce a configurable per-profile GitHub REST request budget that counts retries and fails closed before exceeding the limit.
- Abort in-flight sibling repository requests and stop scheduling new work after fatal rate-limit or request-budget errors.
- Expose the request budget through the CLI and composite Action as `max-api-requests`.

## v0.1.20 - 2026-07-11

- Track how many repositories Buildmarks tried to read and withhold normal scores when at least half could not be read completely.
- Exclude repositories with truncated GitHub file trees from scores and gap hints instead of treating unobserved files as absent.

## v0.1.19 - 2026-07-07

- Warn private-local users that generated SVG, HTML, and JSON artifacts can reveal owner-supplied private repository metadata if committed to a public profile repository.
- Keep authenticated private-local repository listing page sizes independent of filtered owner matches to avoid excess GitHub API calls when organization repositories are interleaved.
- Add a tag-driven npm release workflow for Trusted Publisher OIDC publishing.

## v0.1.18 - 2026-07-07

- Package npm library imports from built `dist/index.js` with generated TypeScript declarations at `dist/index.d.ts`.
- Add a `prepack` build step so `npm pack --dry-run` verifies the packaged JavaScript and declaration output.
- Disclose that built-in private-local collection does not read private README text and may therefore miss private setup guidance.

## v0.1.17 - 2026-06-18

- Simplify card headers so profile and repository cards show only the subject on the left and the tier on the right.
- Move the visible Buildmarks version into the footer next to the card scope and generated date.
- Remove embedded SVG `View report` links because GitHub profile README image clicks are controlled by surrounding Markdown.
- Remove `--report-href` from card rendering CLIs so generated cards no longer expose a non-working report-link expectation.

## v0.1.16 - 2026-06-18

- Redact private repository owner names from scored repository outputs and static reports.
- Reject unsafe direct private repository scoring inputs before repository cards can expose names or URLs.
- Show the visible `Public + Private Projects` label on private-local profile cards instead of leaving the scope only in screen-reader text.
- Find README, license, contribution, code-of-conduct, and test files from the Git tree when GitHub community profile data is missing.
- Avoid counting directory entries as example or fixture files in codebase-shape scoring.
- Reject blank GitHub repository identifiers in collected API responses before making detail requests.
- Update collector documentation so implemented private-local support is no longer described as future work.
- Avoid claiming private repositories are included when private-local collection returns only public repositories.
- Apply private-local disclosure validation to direct improvement suggestions.
- Number redacted private repositories sequentially among emitted private repositories instead of using their scan position.
- Reject missing GitHub CLI option values when the next token is another option flag.
- Reject empty local input, SVG output, report output, and GitHub username values before they can resolve to the workspace or write fallback artifacts.
- Reject option-like positional values in local auxiliary CLIs instead of treating mistyped flags as file paths.
- Count root-level `tests/`, `test/`, `spec/`, and `__tests__/` source files as test files in codebase-shape scoring.
- Treat non-boolean direct scoring and suggestion inputs as missing instead of accepting malformed truthy values.
- Validate non-empty `username`, `output`, `report-output`, and private-local token Action inputs before setup or artifact generation.
- Trim local profile identity strings and reject blank local date strings before scoring or repository-card lookup.

## v0.1.15 - 2026-06-18

- Replace context-dependent `Collaboration` and `Public Adoption` front-card dimensions with always-measurable `Usability Surface` and `Project Stewardship` dimensions.
- Keep popularity and public collaboration activity out of default profile-card tier rows so cards do not show unfinished project areas.
- Reject private or hidden-name local repository inputs unless the profile explicitly enables private-local project collection.
- Disclose reports with no eligible repositories instead of silently rendering an unexplained Gold V card.
- Normalize invalid runtime SVG theme values to the safe auto theme.
- Make fallback SVG and HTML output scope-neutral so failed private-local runs do not claim they reviewed public projects only.

## v0.1.14 - 2026-06-18

- Omit unavailable and context-only dimensions from profile card tier rows so private-local cards no longer show `Public Adoption` as `N/A` on the visual card face.

## v0.1.13 - 2026-06-18

- Render profile and repository card scores as Gold, Platinum, and Diamond tiers while preserving underlying 0-100 scores in screen-reader descriptions, progress bars, and reports.

## v0.1.12 - 2026-06-16

- Share common GitHub CLI option parsing across live GitHub card, report, and artifact commands.
- Expose repository overall score weights as a typed constant and test that the weights stay normalized.
- Detect common CI configuration files beyond GitHub Actions, including CircleCI, Travis CI, Jenkins, Azure Pipelines, GitLab CI, and Drone.
- Derive renderer version assertions from the package version export instead of hard-coding the current version string in tests.

## v0.1.11 - 2026-06-13

- Preserve GitHub recursive tree truncation warnings through collected file details and profile report limits.
- Reject non-decimal CLI repository limit values such as hexadecimal or exponent notation.
- Fall back to the current date when SVG card input contains an invalid generated date string.
- Collect repository details with bounded concurrency and disclose deferred live activity aggregates in generated reports.
- Classify GitHub 403 responses more precisely, reject private-local token owner mismatches, and keep private-local report and gap disclosures out of public-only wording.
- Harden fallback artifact writes and SVG/HTML text sanitization for malformed output paths, protocol-relative report links, and control characters.
- Type profile labels as a fixed public union and tighten public-only private-repository disclosure validation.
- Split public-only and private-local GitHub collector policy validation, disclose public-only collection explicitly, align static-report timestamps, and avoid duplicate scoring in combined GitHub artifact generation.
- Omit individual repositories that fail detail collection while disclosing the omitted count, add bounded live-collector policy caps, and apply short GitHub request timeouts with transient retries.

## v0.1.10 - 2026-05-31

- Add clearer spacing between the Buildmarks brand mark and the visible package version on generated SVG cards.

## v0.1.9 - 2026-05-31

- Show the Buildmarks package version beside the top card brand mark on generated SVG cards.

## v0.1.8 - 2026-05-31

- Raise the default `max-repositories-scored` profile summary limit from 8 to 12 so default cards and reports reflect a wider project sample.

## v0.1.7 - 2026-05-31

- Fix the `max-repositories-scored` Action and CLI option so it limits the repositories summarized in profile cards and static reports.
- Add regression coverage for the repository summary limit in scoring and report generation.

## v0.1.6 - 2026-05-31

- Rebalance the front SVG card layout so score bars use the right side of the card instead of leaving a mostly empty score column.
- Render the `Project Care` score as a smaller top-right summary rather than a large detached number.
- Refresh committed example SVG assets to match the current renderer.

## v0.1.5 - 2026-05-31

- Simplify the front SVG card by removing source-disclosure subtitle lines, scope labels, repository counts, mark counts, activity-window text, score-band text, and the color legend.
- Reduce the front-card overall score size so the card reads more like a profile mark than a scoreboard.
- Keep private-local and scoring limitations in reports, docs, and accessible descriptions instead of placing them on the visual card face.

## v0.1.4 - 2026-05-31

- Remove repetitive stiff wording from the front SVG cards.
- Render compact highlight chips such as `Tests`, `CI`, and `Changelog` instead of long explanatory sentences.
- Show four front-card highlights so important maintenance marks are less likely to be hidden.
- Keep longer explanations in reports and docs while making profile README cards cleaner.

## v0.1.3 - 2026-05-31

- Add explicit private-local collection for owner-controlled GitHub Action and CLI runs.
- Require an explicit token before private-local collection starts.
- Redact private repository names and omit private repository URLs in generated profile data.
- Keep public-only collection as the default behavior.

## v0.1.2 - 2026-05-31

- Add explicit private-local rules for owner-supplied private repositories.
- Render private-local cards with the `Public + Private Projects` label instead of public-only wording.
- Show public adoption as `N/A` on private-local cards and exclude it from the overall score.
- Shift SVG card front matter from a large `/100` overall score to a count of project details found across checked repositories.
- Rename the card details section and report link to make the front card less defensive.
- Treat public collaboration as context instead of a score penalty for independent-builder profiles.
- Add rough codebase-shape details from the Git tree without reading source contents or counting lines.
- Add a repository activity window policy and Action/CLI input so old repositories can be skipped before per-repository collection.
- Document the real profile README adoption smoke-test path.
- Add notes for future public issue, pull request, and outside-contributor checks.
- Add a storage-neutral cache contract before any hosted endpoint work.
- Add committed example SVG files for profile, repository, and improvement cards.

## v0.1.1 - 2026-05-30

- Published the `buildmarks` npm package as a library package.
- Kept the GitHub Action as the recommended v0 profile README adoption path.
- Documented that npm has no official `bin` command contract yet.
- Added npm package dry-run checks to CI.

## v0.1.0 - 2026-05-30

- First public Buildmarks foundation release.
- Added fixture-based scoring and SVG rendering for public GitHub project practices.
- Added local CLI commands for profile cards, repository cards, improvement cards, and static reports.
- Added a public-only GitHub REST collector for backend-free profile README artifact generation.
- Added the `0disoft/buildmarks@v0` composite GitHub Action.
- Added docs for scoring, anti-gaming principles, public GitHub collection boundaries, and collector operations.
- Added repository CI and community health templates.
