# Moved projects and issue keys

Status: accepted for schema 15 and snapshot 12. The production D1 upgrade and Worker deploy wait for owner approval.

## Problem

`project_rename` moves every issue and memory of a project to a new name and leaves nothing behind.
After a rename, `list --project OLD` answers with no issues and no hint, and `create` under the old name starts a new project.
An agent whose notes still name the old project works in an empty project without knowing it.

An issue's key also names its first project. When a project is renamed, its issues keep keys such as `railscan-12` while new issues get `sigfactory-1`, and nothing can give the old issues keys of the new name.

Jira solves both: a renamed project or a moved issue gets a new key, the old key stays reserved, and a link to the old key goes to the issue under its new key.

## Decision

### A moved project name stays as a link

`project_rename` records the old name and the name it moved to in `project_moves`.
Every later operation that names the old project acts on the new one: reads, writes, filters, and the `project` value of an `update`. The result carries `project_moved: { from, to }`, so the caller can correct its notes.
A rename of a project that was itself renamed earlier keeps one hop: every name that moved to the old name now moves to the new name.
A rename to a name that moved away earlier makes that name a project again, and its link goes away.
`projects` lists the links in `moves`, in name order.

A moved name holds no issue and no memory: the rename moved them, and every later write is sent on.

### An issue has a fixed id and a key that can change

The id of an issue is the key it got first. It never changes, and every table refers to the issue by it.
The key is what callers read and write. For most issues the key is the id.
When an issue gets a new key, `issue_keys` records the new key as current and the earlier key as old, both naming the id.
Only renamed issues have rows, so the upgrade writes nothing and an ordinary read pays nothing.

Every key that an issue ever had stays in `issue_keys` as its primary key, so no two issues can ever have the same key, current or old.
A new key takes its number from the counter of its prefix, as a new issue does, so a counter never hands out a number that a key already holds.

At the operation boundary, every issue reference in the input is resolved: a current key or an old key gives the id.
Every issue reference in the output is written as the current key. An old key in the input adds `key_moved: [{ from, to }]` to the result, so the caller can correct its notes.
`issues.sort_key` follows the current key, so lists and cursors run in key order.

The resolution costs a caller that names ids no D1 round trip. An operation runs with the names as given first. A key that is not an id names no issue row, so the domains refuse it, and only then does the boundary read `issue_keys` and run the operation again. The current keys of the store are read beside the operation, in the same D1 trip, so the output is written with no read after it. Rename keys are rare, so that read stays small. A store with more than 1000 renamed issues reads the keys of each result after the operation instead.
A moved project name has no such refusal: an empty list is a valid answer. So an operation that names a project reads `project_moves` before it runs.

Bodies and comments are text. A key written in them is not rewritten, and a reader follows it as an old key.
Memory IDs stay as they are: a memory has no key of its own.

### Renaming keys

`project_rename` takes an optional `prefix`. With it, every issue of the renamed project whose key has another prefix gets the next number of that prefix, in key order. A child keeps its place under its parent: `railscan-3.2` becomes `sigfactory-40.2` when `railscan-3` becomes `sigfactory-40`.
The new keys and the move of the project are written in one batch, so a reader never sees half of a rename.

## Options compared

**Rewrite the id in every table.** A rename would update each row that names the issue in about twenty tables, and record the old id as a link.
Callers see the same result. But each rename writes many rows, the request receipts and identity triggers that refuse an update would need exceptions, and the change feed would hold ids that no longer exist. Refused.

**Only link the project name.** Smaller, but an issue would keep the prefix of its first project forever. Refused, because a key that names the wrong project misleads the same way an empty project does.

**Refuse every operation on a moved name.** Safer against a mistaken rename, but each agent with an old note would fail until a person fixed the note. The `project_moved` field gives the same warning without the failure. Refused.
