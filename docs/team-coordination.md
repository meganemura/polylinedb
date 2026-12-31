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

A new request or knowledge entry takes the prefix of its work, so a question about `ra-1` is `ra-r1` whichever repository you run `pd` in. `--prefix` names another.

## Set up a team

1. A person creates the goal as an epic, and the work as its children. An agent may start only work labeled `ready`.
2. A person or a lead creates one role for each standing post, and names who each reports to:

```sh
pd role put lead --title Lead --charter 'Order the work and answer questions'
pd role put builder --title Builder --charter 'Write the parser' --reports-to lead
pd role put reviewer --title Reviewer --charter 'Check what the builder hands over' --reports-to lead
```

3. Label work with `role:SLUG` to put it first in `next` for that role. Work without a role label is offered to everyone, and `pd start --role SLUG` adds the label.
4. Start each agent with one line: its role and `pd context --role SLUG`. Everything else it needs is in the answer.

The role `owner` always exists for `ask` and `handoff`, and only a person acts as it.

## Leases and agents that stop

`pd start` holds the work for 1,800 seconds, or for `--ttl` 30 to 3,600 seconds.
Progress notes do not extend the lease. Run `pd start` on the same work again to extend it, for example before a long test run.
When it ran out and nobody took the work, `pd start` takes it again, and `pd update` continues.

An agent that stops without a word leaves its work `in_progress` until the lease runs out.
Then the work shows `claim_state: expired` with its last note, next step, and evidence, and a replacement runs `pd start` on it.
Before that, `pd start` fails with `claim_conflict`, which names the holder and other work to take.
A question that the stopped agent had accepted stays in `next` for its role, and any holder of the role answers it with `pd done`.
A handoff that nobody accepted is still open, and the replacement accepts it.

## Give work back

`pd done REQUEST --return --reason TEXT` gives back a handoff you accepted.
The work is `open` again under the sender's role with no lease, and the sender's role hears the reason.
The sender, or whoever replaced it, starts the work and offers it again when the gap is closed. The new offer is a new request.

## Use the MCP tools

A project such as `sigfactory` names a shared goal that can span repositories.
Use the explicit or previously confirmed project name, including legacy names.
If the project is unknown, call `pd_run` with only `session_id`. Follow
`next_projects_after` with `projects_after` and the same session until the
cursor is absent or null. Match the returned goals and repositories locally.
Use a unique charter match or offer the project names and one-line goals for
the user to choose from.

The tools take the same input as the commands, with `project`, `session_id`, and `request_id` in every write.
Make one lowercase UUID for `session_id` when the session starts and keep it. Make a new `request_id` for each call, and reuse it only to retry that call.

```jsonc
// team_context
{ "project": "sigfactory", "role": "reviewer" }
// team_start: the request at the top of next
{ "project": "sigfactory", "target": "pd-r1", "role": "reviewer", "session_id": "SESSION", "request_id": "NEW_UUID" }
// team_update
{ "project": "sigfactory", "work_id": "pd-1.1", "role": "reviewer", "note": "Edge cases pass", "next_step": "Check 1 MB input",
  "evidence": "https://ci.example/run/7", "session_id": "SESSION", "request_id": "NEW_UUID" }
// team_ask
{ "project": "sigfactory", "to_role": "builder", "from_role": "reviewer", "work_id": "pd-1.1", "body": "Is a lone quote an error?",
  "session_id": "SESSION", "request_id": "NEW_UUID" }
// team_handoff
{ "project": "sigfactory", "work_id": "pd-1.1", "from_role": "reviewer", "to_role": "builder", "next_step": "Cover the lone quote",
  "session_id": "SESSION", "request_id": "NEW_UUID" }
// team_done: work, or a request with outcome done, decline, cancel, or return
{ "project": "sigfactory", "target": "pd-r1", "role": "reviewer", "outcome": "return", "reason": "A lone quote is not covered",
  "session_id": "SESSION", "request_id": "NEW_UUID" }
```

## Move from a template of your own

Many teams keep the same facts in issue comments and labels, under rules written into each agent's prompt. Move one project at a time:

| What the template does | Now |
| --- | --- |
| A comment such as `[HANDOVER]` with state, next step, and links | `pd update --note --next --evidence`, then `pd handoff` |
| A label or a tag that names who should answer | `pd ask ROLE --work ID --body TEXT` |
| Reading every issue in turn to look for messages | `pd context` once, then the `notifications` in each answer |
| A decision log in a comment or a file | `pd update --decision TEXT --reason TEXT --source-ref REF` |
| A pinned comment with the goal and the rules of a post | An epic for the goal, and the charter of a role |

1. Upgrade the store and create the roles.
2. Let each agent finish or hand off what it holds. Copy only what is still true into `pd update`: the state, the next step, and the evidence. Old comments stay readable with `pd show`.
3. Remove the old rules from the prompts in the same step. An agent that follows both writes everything twice.

The commands `claim`, `role`, `comment`, and `update --expect` keep working beside these, so agents can move one by one.
A comment notifies nobody. While some agents still write comments, address the others with `pd ask`.

## Troubleshooting

| What you see | Why, and what to do |
| --- | --- |
| `claim_required` on work you started | The lease ran out, or another process of yours uses another session. Run `pd start` on the work again. Outside a Git checkout, and in a shared one, set `POLYLINEDB_SESSION_ID`. |
| Two agents hold one session | They share a checkout. Give each its own `POLYLINEDB_SESSION_ID`. |
| A question gets no answer | Nobody holds or runs that role. `pd context` shows the holder of each role in `team`. pd wakes no agent, so start one, or ask another role. |
| `next` is empty | No open work without a blocker is labeled `ready`, or it waits for a person. `pd list --status open` shows the rest. |
| `omitted` is not zero | The answer reached `--max-bytes`. Raise it, or read the next page with `--after`. |
| `not_found` for a role | Create it with `pd role put`. |
| The same notices in every answer | They stay unread until you pass `--ack-seq` with the newest `seq` you handled. |
| `invalid_input` for `--ack-seq` | The position is from another store or from before a restore. Use `latest_seq` from the answer. |

## What is guaranteed, and what is not

Guaranteed, on a local store and on D1:

- One session holds a piece of work at a time, and a session whose lease ended cannot write to it with these commands.
- Each write happens whole or not at all, and a repeated `request_id` takes effect once.
- Work moves to another role only when that role accepts it, and a question never closes or moves work.
- Displaying a request or a notice neither accepts nor acknowledges it.

Not guaranteed:

- pd starts and wakes no agent. A notice waits until the recipient's next call. [Watch issues](watch.md) wakes a running session on issue changes.
- A lease does not stop a process. An agent whose lease ended can still edit files and push, so keep one worktree for each piece of work.
- pd does not check whether a note or its evidence is true. The `unreadable` mark covers only machine paths and pd IDs with no record.
- Roles are not permissions. Everyone who can write to the project can name any role.
- Order of notices is the order of the writes in one store. A move to another store numbers them again.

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
   - An accepted question can be resolved by any holder of the addressed role, because the session that accepted it can stop
   - `open` -> `answered` (direct `done --result` by recipient) | `declined` | `cancelled` (by sender) | `expired` (when `expires_at <= now`)
5. **Handoff request (`kind = 'handoff'`)**:
   - `open` -> `accepted` (`start` by recipient: atomically transfers lease and role label)
   - `open` -> `declined` (`done --decline` by recipient: ownership stays with sender)
   - `open` -> `cancelled` (`done --cancel` by sender before acceptance)
   - `open` -> `expired` (when `expires_at <= now`; ownership never transfers silently)
   - `accepted` -> `returned` (`done --return` by recipient: the lease ends and the work is `open` under the sender's role) | `completed` (`done`)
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
| `claim_conflict` | Another active session holds the work | Inspect `details.current_holder` and pick a candidate from `details.next_candidates`. A holder that stopped loses the work at `expires_at` |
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
