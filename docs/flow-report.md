# Find where work waited

Run the read-only report against a local store. It accepts a project and a past
window in Unix seconds. The command refuses cloud connections.

```sh
pd report --project example --from 1798675200 --until 1798761600
```

Save reports at observation time. For a history of the ready inventory, pass
`--file observations.json` with a JSON array of those reports from the same project
(up to 16 MiB), or use `--file -` for standard input. Without saved observations,
`ready_history` is empty and `ready_snapshot` still shows the current inventory.

The source checkout also includes a script for reading a database file directly.
Install the project dependencies before running it.

Use a local SQLite store or a consistent SQLite backup. Use the project currently stored on the issues and two Unix timestamps in seconds. The example covers one day.

```sh
node scripts/flow-report.ts store.sqlite example 1798675200 1798761600
```

The report opens one read-only transaction. It excludes tasks currently marked for the owner in this project, including from saved ready observations. It includes issue IDs and timings. Keep the output with the project. It contains no issue text or actor names.

- The window includes its start and excludes its end. UTC hours with no closures are omitted. The rate uses the entire window. Only the last closure of each currently closed ticket is available. Reopening clears the earlier timestamp.
- Durations belong to the window in which they end. First claim means the earliest recorded acquisition. Release to reclaim uses explicit releases only. Each pair must span consecutive claim generations in the same store incarnation. Expiration alone does not count. The `reclaim_by_session` field splits those same samples into `same_session` and `new_session`. A person or agent can use multiple sessions, so a new session does not prove a change of assignee. Both actor and session ID must match for a resume. Neither identifier is exported. The median averages the central pair for even sample sizes. The 90th percentile uses nearest rank. Empty samples have null percentiles.
- Ask waits count only time inside the window. Overlapping asks on one ticket count once. Concurrent waits on separate tickets count separately.
- Ready inventory uses the current dependency worklist at observation time, independent of the window. Save successive reports to compare their ready_snapshot IDs and counts. Historical counts cannot be reconstructed from the retained change feed because status events omit the new value. When reading a backup, observed is the read time, not the backup date.

An imported store may lack earlier claim receipts. Project moves assign a ticket's history to its current project.

Pass saved JSON reports from the same project and store after the end timestamp
to include a ready_history series.

```sh
node scripts/flow-report.ts store.sqlite example 1798675200 1798761600 morning.json evening.json
```

Each file contributes only its own ready_snapshot if observed in the window.
The series orders samples by time, merges identical observations and rejects
conflicting observations in the same second. No observations means an empty
series. A measured count of zero is a separate entry. No missing hours are filled.

## Inspect unclaimed work

`ready_claims` groups the same IDs as `ready_snapshot` in the same read
transaction. It uses the observation time even for a historical window.
Only `active` has a current holder. The other groups are `never_claimed`,
`invalidated` (a different store incarnation), `expired` and `released`.
Every group lists IDs. Released entries also include the explicit release
time in Unix seconds, oldest first.

Inspect the oldest releases for work that needs a handoff. Time since
release can include time spent blocked, closed or awaiting verification.
Do not add it to completed release-to-reclaim intervals. Reading an old
backup evaluates expiration at read time.
