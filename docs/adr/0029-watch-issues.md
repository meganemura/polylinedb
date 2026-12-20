# Watching issues between turns

Status: accepted. The CLI only: no MCP operation, no schema change, no Worker change.

## Problem

Several agents on different hosts work one repository through pd. One delegates, asks, or hands work back, and then has nothing to do until another answers.
Three ways to pick the answer up were available, and each cost something the work could not afford.

- **Wait inside the turn.** `wait` holds the turn open, but one MCP call is capped at 60 seconds, so a long wait is a loop, and each re-wait is another model turn. A measured run of 20 calls of 90 seconds was possible only by driving the loop from one script; through the connector each round costs a model decision.
- **Start a new session.** A scheduled run or a fresh session reads the issue and acts, but it starts from nothing: it pays for the context the stopped session already had, and it arrives on a schedule rather than when the answer does.
- **Poll from the turn.** Reading `show` or the ready worklist in a sleep loop is what the skill already forbids. It costs model calls and still arrives late.

What was missing was a way for a session that is between turns to be told that an issue it waits on changed.

## Decision

### Copy the shape of the owner's own watchers

The owner's plugins already solve "react when something outside changes" twice, in the notion-watch and drawio-watch skills: a `mark` command that accepts the current state, a `follow` command that runs long and prints one report per change, a state folder beside the work, and a process started under the host's monitor tool, whose output reaches the agent as a notification.
pd takes the same shape, with the change feed in place of a page snapshot.

- `pd watch mark DIR ISSUE_ID...` writes `DIR/watch.json`: the issues, the connection and store it was marked against, and the feed cursor, taken from `changes --head`. The agent runs it again after each of its own writes.
- `pd watch follow DIR` waits on those issues and prints one report per page of events.
- The folder is `.pd-watch/<name>/` in the working directory, gitignored, like `.notion-watch/<page id>/`.

`mark` is also how an agent's own writes stay out of its reports, and for the same reason as in notion-watch: a page's text carries no author, and on a cloud connection every agent of one user writes as one actor, so filtering by actor would drop the work of other agents too. Everything written before a `mark` is seen, whoever wrote it.

### A Stop hook only for a host with no monitor tool

Claude Code streams a running command's output to the agent, so a follower started once per session is enough there.
Codex, Antigravity, and Cursor have no such tool, but they do run a Stop hook, so `pd watch stop HOST DIR` is a body for one: it waits from the stored cursor and answers "keep going" in the host's own shape, or allows the stop.
The same command serves Claude Code for a user who prefers a hook to a watcher.

### No hook in the user's global settings

The user writes that hook themselves, at project or plugin scope.
`pd` installs nothing for it, and writes nothing under the user's home.

## Alternatives refused

- **A global Stop hook installer** (`pd agent install HOST --stop`, with the watch list under `$XDG_STATE_HOME`). It was built first and refused: a hook in `~/.claude/settings.json` changes every session the user starts, including the sessions that have nothing to do with pd, and a released `pd` on the PATH without the command would fail those hooks. The watcher needs no hook, and the hook body that remains is one line the user puts where it applies.
- **Filtering the agent's own events by actor.** A local store has one actor per repository and a cloud connection derives the actor from authentication, so every agent of one user shares it. Dropping the actor's own events would drop the events the agent is waiting for.
- **Waiting inside the turn.** Measured: one MCP call times out at about 120 seconds whatever `timeout` asks for, and a 90-second call that returns empty needs another model turn to wait again. The CLI has no such cap, so the watcher waits in calls of 50 seconds and the model is not involved until something happens.
- **A webhook or a WebSocket.** Either needs a public endpoint or a kept connection, and the session is local. The feed read a waiting follower makes is one read a second, which the store already serves for `wait`.
- **Keeping the state under the user's home, keyed by the working directory.** A folder beside the work is visible to the person, is removed with the worktree, and lets one session watch two sets of issues; a digest of a path under the state home did none of that.

## Consequences

- A session must stay open to be woken. Nothing here starts a stopped cloud session; an external process that reads the same feed would be needed for that, and is not part of this decision.
- Each running follower costs about one feed read a second on the store it watches.
- A change someone else makes between an agent's write and its `mark` is taken as seen. The skill tells the agent to keep that gap short, and the follower drops a page whose cursor a `mark` moved while the wait was open.
- The reports and the stop answer are bounded in lines and bytes, because each line wakes an agent and a host truncates a long continuation reason.

[Watch issues](../watch.md) has the commands, the host formats, and the limits.
