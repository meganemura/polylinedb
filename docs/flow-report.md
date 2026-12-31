# Find where work waited

Use a local SQLite store or a consistent SQLite backup. Use the project currently stored on the issues and two Unix timestamps in seconds. The example covers one day.

```sh
node scripts/flow-report.ts store.sqlite example 1798675200 1798761600
```

The report opens one read-only transaction. It includes issue IDs and timings. Keep the output with the project. It contains no issue text or actor names.

- The window includes its start and excludes its end. UTC hours with no closures are omitted. The rate uses the entire window. Only the last closure of each currently closed ticket is available. Reopening clears the earlier timestamp.
- Durations belong to the window in which they end. First claim means the earliest recorded acquisition. Release to reclaim uses explicit releases only. Expiration alone does not count. The median averages the central pair for even sample sizes. The 90th percentile uses nearest rank. Empty samples have null percentiles.
- Ask waits count only time inside the window. Overlapping asks on one ticket count once. Concurrent waits on separate tickets count separately.
- Ready inventory uses the current dependency worklist at observation time, independent of the window. Save successive reports to compare their ready_snapshot IDs and counts. Historical counts cannot be reconstructed from the retained change feed because status events omit the new value. When reading a backup, observed is the read time, not the backup date.

An imported store may lack earlier claim receipts. Project moves assign a ticket's history to its current project.
