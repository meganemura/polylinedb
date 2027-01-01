## People

- Each change now carries its own note. People working in parallel can describe their changes without editing the same two files.

## Agents

- Add one file under `changes/` per change. Run `node scripts/collect-changes.ts X.Y.Z YYYY-MM-DD` when preparing a release. The version check rejects a new release with pending notes. No runtime or storage changes.
