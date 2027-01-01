## People

- The count of merged pull requests is saved repository by repository. When GitHub refuses one, the others still count, and the page names the repositories that today's total lacks.

## Agents

- Failed reads of pull requests and releases log the repository, the reason, the HTTP status, the remaining limit, its reset time and Retry-After.
- No database change. `merged_pull_scans.repositories` now holds when each repository was last counted. The previous version can still read the row.
