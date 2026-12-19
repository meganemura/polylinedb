# Roles and the team board

Status: accepted for schema 16 and snapshot 13. The production D1 upgrade and Worker deploy wait for owner approval.

## Problem

A claim says who holds one issue right now. It says nothing about why anyone is working on it.
When several agents run on one repository for weeks, the work splits into standing posts: a lead who keeps the plan, researchers who each try one idea, an integrator who measures what they submit.
A post outlives the session that fills it. An agent stops, its claims expire, and the goal it was pursuing is only in a chat the next agent cannot read.

Three things were missing.

- **A standing goal.** A claim ends with its lease, so a goal written beside a claim ends with it too.
- **A holder history.** Nothing recorded that one agent handed a post to another, or why the turn ended.
- **One read for the lead.** To see who was working, who was waiting, and who had stopped, a lead listed the claims of every issue in the project and read each one's newest report.

## Decision

### A role is a record of its own, beside the issues

`roles` holds one row per role, keyed by project and slug (`lead`, `research-3`, `integrator`).
The slug never changes: it is what a later session names, and what an issue's label points at.
A role carries a title, a charter (the standing goal, the scope, and the conditions for success and for stopping), and the role it reports to.
`reports_to` names a slug of the same project, never the role itself, and need not exist yet, so a tree can be written in any order.
A role has one version. An edit supplies the version it read, as every other field-versioned write does.

Creation and editing are one operation, `role_put`. Without `expected` it creates and refuses `role_exists`; with `expected` it edits under the version check. A repeat of a creation with the same request UUID returns the original role, through the same request receipts the memories domain uses.

### A hold is one turn at a role, and holds are never deleted

`role_holds` holds one row per turn. Its primary key is the request UUID of the `role_hold` call, so a retry cannot open a second turn.
A partial unique index allows one open hold per role (`ended_at IS NULL`), so two sessions cannot hold a role at once; the second is refused `role_held` with the current holder.
`replace: true` with a reason ends the open hold with `replaced: <reason>` and opens the new one in the same batch, so there is no moment with no holder and no moment with two.
A hold is never deleted and never rewritten: triggers refuse a change to its identity and refuse any update once it has ended. The holds of a role are its holder history, oldest turn included.

The newest report lives on the open hold: a kind (`working`, `waiting`, `idle`, `stopped`), one line of text, optionally who it waits on and when it expects to look again. It replaces the line before it rather than growing a log, because a board reads the newest line and the change feed is where history belongs.
Every timestamp comes from the store's own clock, in SQL. A caller cannot backdate a turn or a report.

### An issue belongs to a role through its label

An issue under `research-3` carries the label `role:research-3`. No new table and no new column joins issues to roles.

A label was chosen over a relation because the label already filters every read an agent and the UI make (`list --label`, the project page, the ready worklist), because an issue can belong to no role or to several without a nullable column or a join table, and because a role that is deleted later leaves a label that still reads as words. The cost is that nothing refuses a label naming a role that does not exist; the board simply shows no such row. A relation can be added later without changing what the label means.

### A role's state is derived, never stored

The board derives one state per role, read in this order and shown worst first:

`unheld` (no open hold) → `stopped` (the holder said it stopped) → `errored` (a live claim on one of its issues reported an error) → `quiet` (no report, or a last report of `working`, and no claim change for the claim module's quiet window; or a named wake time missed by that window) → `waiting` (the holder waits, or one of its runs waits) → `idle` → `working`.

Nothing writes a state, so no state can be stale, and the rules read the claim run states the claim module already decides.
`role_list` returns the rows in that order with the counts of the states a person acts on, so a lead reads one number before any row.

The board is one bounded read. It reads the roles of the project, their open holds, and only the issues of that project that carry a `role:` label, never the claims of the store. On a store of 2,000 issues and 2,000 claims with 8 roles it runs 6 SQL reads and answers in about 5 KB, the same as on a store of 40 issues; `docs/performance.md` records the numbers and `scripts/role-board-cost.ts` runs the measurement.

### A role grants nothing

Holding a role is not authority. No gate reads a role. An agent that holds `lead` still needs its own active claim to write to an issue, still may claim only an issue labeled `ready`, and still cannot set `in_progress` without a claim proof.
The charter may describe what a role is expected to do; it never decides what its holder may do. `role_leave` is marked destructive in the operation policy because it ends a turn, and nothing else about roles is owner-only: a cloud or local agent may create a role, hold one, and report on it.

## Options compared

**Put the goal on a long-lived claim.** A claim with a long TTL could carry a charter. Refused: a claim is tied to one issue, a lease that outlives a session blocks the next one, and the renewal rules would have to learn two meanings.

**A new relation table for role ownership.** Refused for now, as above; the label already filters every existing read.

**Store the state.** A column, written by each report and each claim change. Refused: it would be wrong whenever the clock passed the quiet window with nothing writing, and a board that lies is worse than none.

**A separate roles service.** Refused: the value is that one read joins roles to the claims and issues of the same store.

## Left for later

- Role events in the change feed, so `wait` can return when a role is left, taken, or reports. Today a watcher polls `role_list`.
- A resume snapshot: the reproduction steps, the unpublished artifacts, and the next experiment a successor needs. The charter holds the standing goal, not the state of the work in flight.
- A warning when two roles own the same issue, and when a role's charter overlaps another's.
- A refusal, or a note, when a `role:` label names a role the project does not hold.

## Rollout

Schema 16 adds three tables, one partial unique index, one history index, and three triggers. The upgrade writes no row: a store that had no roles has none after it.
A local store upgrades with `pd upgrade`. The D1 upgrade and the Worker deploy are the owner's to run, as every schema change is.
An older Worker refuses the role operations by name; the cloud client turns that refusal into a sentence that says to deploy a newer Worker.
