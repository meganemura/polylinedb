# Agent workflow contract

The bundled skill uses MCP operation names and schemas across connectors.
It keeps candidate order in session memory as `recommended_ids`.
The order helps selection. The claim gate owns the readiness and holder decision.
Agents refetch ready candidates before each claim attempt because another actor can change prerequisites or ownership after ranking.

The current MCP vocabulary represents ready work as `dependency_worklist` with `state: "ready"`.
`claim_show`, `claim_acquire`, `claim_renew`, and `claim_release` supply the issue lease lifecycle.
`claim_report` records one line about the holder's work under the proof alone, and `claim_show` returns it as `claim.run`.
The skill reads schemas at runtime.
Agents enqueue finished work on the shared `queue` branch. The owner, or a landing agent with the owner's standing permission, such as rocky, lands `queue` onto main under the main-lock once Check is green on the queue tip.
Other agents do not push main or take the main-lock.

A successful `claim_acquire` returns `open_blockers`, the ids of active blockers, observed at acquire time.
An empty list means there are none.
Acquire does not fail because of those blockers.
If `open_blockers` is non-empty and the claim was meant to start work, release immediately and pick another issue from the ready worklist.
It also returns `open_asks`, the asks on the issue that wait for a person's answer.
An agent actor claims only issues labeled `ready`, and the store checks that label in the same transaction as the acquisition.
An agent update, close, reopen, comment, item write, or prerequisite edit succeeds only while the agent holds an active claim on the issue, checked in the same transaction as the write.

An agent that needs a person's decision adds an ask with `item_add` and keeps its claim.
The ask takes the issue off the ready worklist and lists it in owner waits and the `/ui` You lane.
The agent reports `blocked` with `claim_report` and waits for the `answered` event from the `wait_from` position that `item_add` returned.
A person answers on the `/ui` page or through a human actor that did not ask; an agent cannot answer.
An acceptance condition is a check, which the agent meets with an evidence line.
`close` and `claim_handoff` refuse with `items_open` while an ask is open or a check is unmet.
[Coordinate issue ownership](claims.md#ask-a-person-and-check-the-result) has the rules and their limits.
An agent that finds a problem outside the issue it holds files a new issue with `create` and passes the held issue as `discovered_from`.
The link records where the new issue came from. It never blocks ready, close, or claims, and it cannot change after create.
`show` returns `discovered_from` on the new issue and `discovered` on the held one, and the `/ui` issue page shows both as links, so a person sees what a piece of work surfaced and a later agent can trace why an issue exists.
An agent asks instead of adding `owner-decision` or `owner-action`. Those labels still mark an issue that waits on the owner, for an issue that is itself the owner's work and for issues labeled before asks existed.
Local connections set the agent kind and actor per host, as [local agent actors](agent-actors.md) describes.
Cloud connections derive a human actor from authentication until per-agent tokens exist, so the agent gates do not apply there yet.

`recommended_ids` is a preference order only.
A ready ID that the order omits stays claimable, and the skill never limits its choice to the order.
The ready worklist leaves out issues labeled `main-lock`, so the repository lock issue never enters the ranking.
The main-lock is a short claim on that lock issue, found with `list` and the `main-lock` label, and serializes the owner's pushes to main.
The issue pointer is a comment from the claim holder whose whole body is `tip: <40-character SHA>`.

A verified remote SHA precedes the tip comment because a local commit does not establish a remote tip.
Any number of agents may push `queue` without force at the same time. A rejected push leads to fetch, rebase, conflict resolution, and another push, so `queue` needs no lock.
After the enqueue, the agent sets the issue `open`, replaces `ready` with `main-wait`, and releases the lease.
Whoever lands `queue` onto main claims the issue again, closes it, and then releases that claim.
Close comes first, because close requires the current proof.
Each work commit adds its own entry under `## Unreleased` in both changelogs: [CHANGELOG.md](../CHANGELOG.md) for agents, with fields, errors, secrets by name, schema, and deploy steps, and [CHANGELOG.human.md](../CHANGELOG.human.md) for people, in plain English.
A landing adds no changelog commit, so it starts no extra Check run. Check does not run on main, which only receives queue tips that already passed it.
Neither changelog names pd issue ids, because readers cannot open pd. Each entry describes the change in words.
Commit messages follow the same rule: they describe the change in words and never name a pd issue id. The `tip:` comment on the issue links pd to git.
The `commit-messages` job in `.github/workflows/check.yml` runs `scripts/commit-messages.ts` on the pushed range only, so earlier history is not checked again.
The Check workflow runs each OS and Node pair as four parallel jobs: `static` (typecheck, architecture, `/ui` latency), `unit` (`npm test`), `d1` (`npm run test:d1`), and `package` (Worker build, Worker integration, package test). A landing waits for the whole run to succeed, not for a job name.

Cloud agents use Node 24 for local tests. Use Node 24.20.0 or a later Node 24 release to meet `package.json` `engines.node`.
Test commands stop before tests start on an unsupported runtime and print the actual version and required range.

For a handoff, the agent records progress and releases the lease while leaving the issue open.

## Land work in this repository

This repository lands work through the shared `queue` branch. Every agent uses that name.

1. After the claim, branch the worktree from the queue tip: `git worktree add ../work-ISSUE_ID -b work/ISSUE_ID origin/queue`. Push no branch other than `work/<issue id>` and `queue`.
2. Fetch `queue` and rebase the finished commits onto it. Resolve a conflict in the code; do not abort the rebase and do not stop only because of a conflict. Keep both entries in a changelog conflict.
3. Run the full test suite on the rebased commits. Only this run counts. A failure blocks the push.
4. Push `queue` without `--force` or `--force-with-lease`. If the push is rejected, go back to step 2. Never rewrite commits that other agents pushed.
5. Verify the remote queue tip, then hand the issue off with one `claim_handoff` call: the issue proof, the claim revision, a new request UUID, `tip` set to the queue tip SHA, and `summary` set to the changed paths, commit SHAs, and verification result. Report any `land_order_warnings` to the user.

Kill only the processes that you started, by their PID. Other agents may run tests in the same container.
A release is a version bump that lands on main through `queue`, as [releasing](releasing.md) describes. Never push a release tag or run `npm publish` by hand.

The owner lands `queue` onto main. Rocky, the owner's landing agent, has the owner's standing permission to land without asking each time.
The owner can make another agent a landing agent, in the owner's own words to that agent. It follows the same steps as rocky, and an agent that did not write the change checks it before it lands. A version bump still needs the owner's word, because landing it starts a release.
Rocky lands only under the `main-lock` claim, and only a queue tip whose Check workflow succeeded on that exact commit:

1. Acquire the `main-lock` issue as [claims](claims.md) describes.
2. Fetch `main` and `queue`. Confirm that `main` is an ancestor of the queue tip and that Check succeeded on the queue tip SHA.
3. Push that SHA to main as a fast-forward, for example `git push origin SHA:refs/heads/main`. Never force.
4. For each `main-wait` issue that is now on main, claim it, remove `main-wait`, close it with the current proof, and release the claim.
5. Release the main-lock.

Nobody adds a landing-record commit. Agents that are not landing agents never push main and never take the main-lock.

## `/ui` latency budget

[Measure `/ui` latency](ui-latency.md) sets the budget for the Worker `/ui` pages.
`npm run check:ui-latency` is a required check for a change that touches those pages.
The Check workflow runs it on every push except to main, and on every pull request.
A budget miss fails the change.
A feature that cannot meet the budget needs an owner decision before it lands.
