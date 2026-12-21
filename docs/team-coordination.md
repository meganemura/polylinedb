# Team coordination contract

polylinedb coordinates multiple AI agents and people around five concepts and six daily commands.
Existing low-level commands (`create`, `show`, `list`, `update --expect`, `close`, `claim *`, `role *`, `memory *`, `changes`, `wait`) keep their exact behavior and wire formats.

## Five concepts and storage mapping

| Concept | Purpose | Backing storage |
| --- | --- | --- |
| **Team** | Standing roles and holder history | Existing `roles`, `role_holds`, `role_requests` |
| **Goal** | Standing objectives, success and stop conditions | Existing epic issues (`type = 'epic'`) and `roles.charter` |
| **Work** | Active tasks, ownership leases, progress, evidence, next step | Existing `issues`, `issue_claims`, `comments` plus `team_work_state` |
| **Request** | Addressed questions (`ask`) and ownership transfers (`handoff`) | `team_requests`, `team_request_counters`, `team_request_ops` |
| **Knowledge** | Cited decisions, counterexamples, repro steps, and retractions | `team_knowledge` referencing existing `memories`, `resources`, and `issues` |

Notifications are persisted atomically with every team write in `team_notifications`, with per-role read cursors in `team_read_cursors`.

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
- Daily flows require no manual `incarnation`, `revision`, `version`, `claim_proof`, or `request_id`. The CLI maintains a stable session ID per agent (`POLYLINEDB_SESSION_ID` or `--session-id`) and generates per-call `request_id` values unless supplied for explicit retries.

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
   - Explicit acknowledgement (`--ack-seq N`) advances `acked_seq` monotonically.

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
| `claim_required` | Caller session does not hold an active lease on the work | Run `pd start WORK` (or `pd context` to inspect current holder) |
| `request_already_accepted` | Request was already accepted by another session | Inspect `details.accepted_by` and choose another item |
| `request_closed` | Request is already in a terminal state | Read current state via `pd context` |
| `request_expired` | Request passed its `expires_at` deadline | Sender must file a new request or reclaim the work |
| `request_forbidden` | Caller is not permitted for this transition (e.g. non-sender cancelling) | Verify role/actor and target state |
| `handoff_stale` | Work state changed or sender lost ownership before acceptance | Sender must confirm state and issue a fresh handoff |
| `not_found` | Target work, role, request, or knowledge does not exist in this project | Check ID and project with `pd context` |
