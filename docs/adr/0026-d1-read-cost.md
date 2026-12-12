# The read cost of one issue and one project

Status: accepted for schema 14. The production D1 upgrade and Worker deploy wait for owner approval.

## Problem

D1 counts the rows that a query reads, including the rows that it reads and then leaves out of the result.
The Workers Free plan allows 5 million rows read a day across an account. After that, D1 refuses each query that reads more until 00:00 UTC.

On 2026-12-12 one store passed that limit. It had read 10,000 to 200,000 rows a day on the six days before.
Several agents then worked at the same time for six hours, and D1 recorded 5.8 million rows read in 13,000 queries. Two reads caused most of it:

| Read | Runs | Rows read | Rows read in each run |
| --- | --- | --- | --- |
| The claim of one issue, for `show` and for each claim result | 1,207 | 4,613,336 | 3,822 |
| `list` and `search` without a tool | 227 | 1,206,321 | 5,314 |

`claim_requests` had no index on `issue_id`, so the claim read scanned every receipt in the store to find the last report of one issue.
Receipts are never deleted, so the cost of each `show` grew with the history of the store.
`list --project NAME` scanned every issue, because the only project index starts with the tool.

The Worker hid the cause. It answered `internal_error`, and it wrote no log line.

## Decision

Schema 14 adds two indexes and changes no row:

- `claim_requests_issue` on `(issue_id, incarnation, generation, revision)`.
- `issues_project` on `(project, sort_key)`.

`list`, `search`, and the ready and blocked worklists use a statement that requires the project when the caller names one. SQLite cannot use an index for `:project IS NULL OR project = :project`.

The Worker names the daily limit. The code is `storage_limit_reached` with status 503, and the message says which limit it is and when the store works again.
The Worker writes one log line for that failure and one for any other unexpected failure, with the route and the operation.
The caller still gets a fixed message for an unexpected failure, because a database message can name tables, constraints, and account details.

## What still reads the whole store

- `list`, `search`, and the worklists without a project, when the filters match few issues.
- `claim_list` and the lanes of the web view, which read every claim receipt to find the last reports.
- `search` in one project, which reads every issue and comment of that project.

These ran rarely on the day of the failure. Measure them with `cf d1 insights queries --order-by rows_read` before adding an index for them.

## Options compared

- Add the index to schema 13: refused. A deployed database already has schema 13, and the operator commands compare its DDL with the canonical text.
- Store the last report on `issue_claims`: it would make the claim read one row, but it needs a second write in each report and a backfill. The index is enough for the measured cost.
- Delete old receipts: refused. A receipt answers a retry of the request that made it.
- Move to a paid plan: it raises the limit and leaves a read cost that grows with the history.

## Rollout

Apply the schema 14 upgrade before or after the Worker deploy. The current Worker uses `claim_requests_issue` without a deploy, and the project statements need the new Worker.
Each claim receipt and each new issue writes one more row, for its index entry.
See [the migration guide](../d1-migration.md#rollback-of-the-schema-14-upgrade) for the rollback.

## Verification

`test/read-budget-d1.integration.ts` fills a store with 400 issues and receipts on local workerd D1 and reads the `rows_read` count that D1 returns.
`show`, `claim_show`, `claim_acquire`, and `list`, `search`, and `ready` in a project of three issues must each read 60 rows or fewer, on a fresh store and on an upgrade from schema 13. The same `show` on schema 13 reads more than 400.
`test/failure-log.test.ts` checks the answer and the log line for each route.
