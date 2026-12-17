# Public collaboration and maintenance

Deep collection summarizes public issue response traces, public pull request review traces and public external contributor traces. Basic and standard collection do not request them. The older activity fields remain deferred. Read `delivery.repositories[].activity` for the measured sample. These observations never change scores or imply hiring suitability. Buildmarks excludes private contributions and raw commit count.

## Sampling

The public issues endpoint returns up to 100 issues and pull requests updated in the last 90 days, most recently updated first. A full page may omit older items. The collector excludes owner, member and collaborator submissions, known bots and dependency automation accounts. Unknown authors are counted separately. External PR contributors are unique authors in this sample. Open counts describe state, not whether work is overdue.

For the first five external items of each type, the collector checks issue comments and, for pull requests, reviews. Each endpoint is limited to one page of 100. A full response page or failed request excludes that item from the response denominator. The maintainer proxy is the repository owner or an OWNER, MEMBER or COLLABORATOR association. Author replies and bots do not count. Private discussions are invisible.

Issue first-response time is the median in minutes among answered issues. An open issue with no observed maintainer response after 30 days counts as long unanswered. PR responses include maintainer comments or submitted reviews. Empty samples have null rates. A measured zero requires at least one completed check. Only aggregate activity is stored. No comment text or participant list is retained.

## Limits and history

Deep mode uses the existing separate detail budget, up to 20 requests per repository before retries. Lists are cached for 30 minutes. Response timestamps can be reused for an hour when item identity and update metadata match. The local cache contains item numbers and hashed account identifiers, so keep it private. Incomplete observations are retried on the next refresh. Budget exhaustion leaves basic results available.

History uses the latest snapshot date as the end of rolling 7-day and 30-day windows. Resolved and regressed checks require complete intervals within the window. CI recoveries count distinct repositories observed moving from failure to success. Stable publications are deduplicated by repository and publication timestamp. Release observations are sampled. Long-unanswered counts use the latest checked sample in both windows. Missing counts appear as dashes. These summaries need no server.
