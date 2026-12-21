# Team coordination contract

polylinedb coordinates multiple AI agents and people around five concepts and six daily commands.
Existing low-level commands (`create`, `show`, `list`, `update --expect`, `close`, `claim *`, `role *`, `memory *`, `changes`, `wait`) keep their exact behavior and wire formats.

## Five concepts and storage mapping

| Concept | Purpose | Backing storage |
| --- | --- | --- |
| **Team** | Standing roles and holder history | Existing `roles`, `role_holds`, `role_requests` |
| **Goal** | Standing objectives, success and stop conditions | Existing epic issues (`type = 'epic'`) and `roles.charter` |
| **Work** | Active tasks, ownership leases, progress, evidence, next step | Existing `issues`, `issue_claims`, `comments` plus `team_work_state` |
| **Request** | Addressed questions (`ask`) and ownership transfers (`handoff`) | `team_requests`, `team_request_counters` |
| **Knowledge** | Cited decisions, counterexamples, repro steps, and retractions | `team_knowledge` referencing existing `memories`, `resources`, and `issues` |

Notifications are persisted atomically with every team write in `team_notifications`, with per-role read cursors in `team_read_cursors`. Each write also stores a receipt in `team_op_receipts`.

## Six daily operations

| CLI command | MCP operation | Access | Purpose |
| --- | --- | --- | --- |
| `pd context [--role SLUG]` | `team_context` | read | Join or resume in one bounded call without marking notifications read |
| `pd start TARGET [--role SLUG]` | `team_start` | write | Claim a work issue, accept a request/handoff, or take a role |
| `pd update WORK --note ... [--next ...]` | `team_update` | write | Record progress, next step, blocker, evidence, or knowledge |
| `pd ask TO_ROLE --work WORK --body ...` | `team_ask` | write | Record an addressed question once, visible to both sender and recipient |
| `pd handoff WORK --to TO_ROLE --next ...` | `team_handoff` | write | Propose ownership transfer; transfer completes only on explicit `start` |
| `pd done TARGET [--result ...]` | `team_done` | write | Complete work (with evidence and lease release) or resolve a request |

### Compatibility with existing commands

- `pd context`: keeps every existing top-level store/repository field (`connection`, `store`, `project`, `tool`, `prefix`, `actor`, `actor_kind`). When a project is selected, adds `team_context` fields (`goals`, `team`, `role`, `work`, `requests`, `knowledge`, `notifications`, `next`, `cursor`, `omitted`).
- `pd update`: calls with `--expect` or only legacy field flags (`--tool`, `--project`, `--body`, `--status`, `--type`, `--priority`, `--label`, `--clear-labels`, `--resources-reason`) continue to run legacy field updates. Calls with team-update flags (`--note`, `--next`, `--evidence`, `--blocker`, `--decision`, `--counterexample`, `--repro`, `--source-ref`, `--retract`, `--supersedes`, `--role`, `--ack-seq`) run `team_update` without manual versions or proofs.
- Daily flows require no manual `incarnation`, `revision`, `version`, `claim_proof`, or `request_id`. The CLI derives a stable session ID and generates per-call `request_id` values unless supplied for explicit retries.

## Which session holds the work

A lease belongs to one actor and one session ID, and the session ID is what tells two agents of one actor apart.
Without `--session-id` or `POLYLINEDB_SESSION_ID`, the CLI derives it from the actor, the host name, and the checkout: the nearest parent folder that holds `.git`.
Two worktrees are therefore two sessions, and a new process in the same checkout continues the lease of the last one.
Agents that share a checkout must each set `POLYLINEDB_SESSION_ID` to a UUID of their own. Without it they are one session, and nothing stops them from writing over each other's work.
On a cloud connection every agent signs in as the same person, so the sender of a request is told apart by role and session, not by actor.
An MCP client passes its own `session_id` and keeps it for the whole session.

## Retries and competing writes

Each write commits its checks, its changes, its notifications, and its receipt in one transaction, so a write either happens whole or leaves nothing.
When another write changes the work, the lease, or the request in between, the operation reads the state again and answers for the new state, for example with `claim_conflict`.
After a lost response, send the same call with the same `request_id`: it returns the first result and writes nothing. The notifications in a replayed result are the current ones.
The same `request_id` with other input fails with `request_id_conflict`.

## Blockers

`pd update --blocker TEXT` notifies the role that the caller's role reports to, or `owner` when it reports to nobody, and every role with an open or accepted request on that work.
The same text again notifies nobody. `--clear-blocker` removes the blocker without a notification.

## Evidence others can follow

Cite what another machine can open: a commit, a pull request, a CI run, or a pd ID. Never write credentials into a note, an evidence text, or a source reference, because every reader of the project sees them.
pd stores these texts as data. It never opens or runs what they name.
A row carries `unreadable` when a reader cannot follow it: `local_path` when the text names only files on the writer's machine, and `missing_record` when a source reference has the form of a pd ID and no record of this project has it.
The write still succeeds. The writer sees the mark in the answer, and the recipient sees it in `pd context`, so ask the sender for another source before their machine is gone.

## Reading a large project

`pd context` fits its answer into `--max-bytes` (2048 to 65536 bytes) and says in `omitted` how much it left out.
`cursor.next_after` names the last work item shown. Pass it as `--after ID` for the next page, until it is `null`.

## Target ID resolution

- `<prefix>-r<N>` (for example `pd-r1`): a `Request`.
- `<prefix>-k<N>` (for example `pd-k1`): a `Knowledge` entry.
- `<prefix>-<N>` or `<prefix>-<N>.<M>`: a `Work` issue (shorthand numbers expand with the selected prefix).
- `[a-z][a-z0-9-]{0,31}`: a `Role` slug.

## Conversations (specification examples)

### 1. First join, start, update, and ask while continuing other work

```sh
pd context --role builder
pd start pd-1.1 --role builder
pd update pd-1.1 --note "Tokenizer handles literals" --next "Confirm empty-input contract"
pd ask reviewer --work pd-1.1 --body "Should empty input return [] or throw?"
# Builder continues on another ready issue without polling
pd start pd-1.2 --role builder
```

### 2. Recipient receives notification on its next normal operation, accepts, and answers

```sh
pd context --role reviewer
# Sees incoming open request pd-r1 in requests.incoming and notifications
pd start pd-r1 --role reviewer
pd done pd-r1 --role reviewer --result "Return [] for empty input"
# Original work pd-1.1 stays open/in_progress; answering never closes work
```

### 3. Handoff with explicit acceptance and replacement after abrupt stop

```sh
pd handoff pd-1.1 --role builder --to reviewer --next "Run edge-case tests and close" --evidence "npm test: 12 passed"
# Before reviewer runs start, pd-r2 is open and builder remains responsible for tracking
# Original reviewer stops; replacement joins with no prior conversation:
pd context --role reviewer
pd start pd-r2 --role reviewer
# Atomically: releases builder lease, acquires reviewer lease, assigns role:reviewer, marks pd-r2 accepted
pd done pd-1.1 --role reviewer --evidence "Edge-case suite green"
```

## State transitions (independent axes)

1. **Work status**: `open` -> `in_progress` -> `closed` (existing `issues.status`).
2. **Execution lease**: `never_claimed` -> `active` -> `released` | `expired` | `invalidated` (existing `issue_claims`).
3. **Role assignment**: `role:<slug>` label on the issue plus `roles` / `role_holds` holder history.
4. **Ask request (`kind = 'ask'`)**:
   - `open` -> `accepted` (`start`) -> `answered` (`done --result`) | `declined` (`done --decline`) | `returned` (`done --return`)
   - `open` -> `answered` (direct `done --result` by recipient) | `declined` | `cancelled` (by sender) | `expired` (when `expires_at <= now`)
5. **Handoff request (`kind = 'handoff'`)**:
   - `open` -> `accepted` (`start` by recipient: atomically transfers lease and role label)
   - `open` -> `declined` (`done --decline` by recipient: ownership stays with sender)
   - `open` -> `cancelled` (`done --cancel` by sender before acceptance)
   - `open` -> `expired` (when `expires_at <= now`; ownership never transfers silently)
   - `accepted` -> `returned` (`done --return` by recipient) | `completed` (`done`)
6. **Knowledge (`team_knowledge`)**: `active` -> `superseded` (by newer entry with `supersedes_id`) | `retracted` (explicit retraction with reason).
7. **Notification delivery vs read vs acceptance**:
   - Delivery appends to `team_notifications` in the same transaction as the state write.
   - Display in `context` or normal write responses never advances `team_read_cursors.acked_seq` and never accepts a request.
   - Explicit acknowledgement (`--ack-seq N`) advances `acked_seq` monotonically. A position past the newest notification of the project, such as one kept from before a restore, fails with `invalid_input` and names `latest_seq`.

## Permission and security matrix

| Rule | Enforcement |
| --- | --- |
| Role names grant no privilege | Holding or naming a role never bypasses `agent-gate` or actor checks |
| No privilege delegation on handoff | Handoff transfers issue lease and `role:<slug>` only, never actor credentials or publish authority |
| Exclusive ownership & fencing | Concurrent `start` has one winner; stale session or expired lease fails with `claim_conflict` / `claim_required` |
| Cross-project isolation | Queries and writes scope strictly to `project`; referencing work or requests from another project fails with `not_found` |
| Untrusted content | Stored bodies, notes, evidence, and attachments are data only and never executed |

## Stable error codes and next steps

| Code | Meaning | Recommended next action |
| --- | --- | --- |
| `claim_conflict` | Another active session holds the work | Inspect `details.current_holder` and pick a candidate from `details.next_candidates` |
| `role_held` | Another session holds the role | Pick another role, or take it over with `--replace --reason TEXT` |
| `not_ready` | An agent tried to start work without the `ready` label | Ask the owner to label it, or pick another item |
| `dependency_blocked` | An open prerequisite holds the work | Finish the prerequisite first |
| `conflict` | The work is closed, or it kept changing during the write | Read the state with `pd context` and decide again |
| `items_open` | `done` on work with an open ask or an unmet check | Resolve the named items first |
| `resources_remaining` | `done` on work with an external resource not verified deleted | Delete it and record that with `pd resource update` |
| `request_id_conflict` | The `request_id` was used for another input | Use a new UUID for a new call |
| `claim_required` | Caller session does not hold an active lease on the work | Run `pd start WORK` (or `pd context` to inspect current holder) |
| `request_already_accepted` | Request was already accepted by another session | Inspect `details.accepted_by` and choose another item |
| `request_closed` | Request is already in a terminal state | Read current state via `pd context` |
| `request_expired` | Request passed its `expires_at` deadline | Sender must file a new request or reclaim the work |
| `request_forbidden` | Caller is not permitted for this transition (e.g. non-sender cancelling) | Verify role/actor and target state |
| `handoff_stale` | Another session took the work after the offer | Sender must confirm state and issue a fresh handoff |
| `not_found` | Target work, role, request, or knowledge does not exist in this project. A request to a role that does not exist fails too, except to `owner` | Check ID and project with `pd context` |
