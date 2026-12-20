# Watch issues

An agent that delegated work, asked a question, or handed work back usually has nothing to do until someone answers.
Starting a new session to pick the answer up costs a session, and polling from inside the turn costs model calls.
Instead, the agent says which issues it is waiting on, and a watcher beside the session reports each change to those issues.

```sh
pd watch mark .pd-watch/review pd-1 pd-2      # watch these issues and take the feed as seen
pd watch mark .pd-watch/review                # after each of your own writes
pd watch mark .pd-watch/review --add pd-3     # also watch this one
pd watch follow .pd-watch/review              # print one report per change, until stopped
pd watch stop claude .pd-watch/review         # the body of a host Stop hook
```

The folder is the whole state: `.pd-watch/<name>/watch.json` in the working directory, gitignored, like the `.notion-watch/<page id>/` of the notion-watch skill.
Nothing is written under the user's home, and the CLI installs no hook of its own.

## mark and follow

`pd watch mark DIR ISSUE_ID...` writes `DIR/watch.json` in one rename, mode 0600 in a folder of mode 0700.
It holds the issue ids (at most 50, the limit of one `wait`), the connection name and store identity it was marked against, and the feed cursor.
It holds no credential and no issue text.
Without ids it keeps the ones it holds, and `--add ID` and `--remove ID` edit the list; each form also moves the cursor to the feed head (`changes --head`, one feed read).
An agent that runs `mark` right after each of its own writes never sees its own writes reported.

`pd watch follow DIR` reads the watch, calls `wait` on its issues for the kinds `commented`, `status_changed`, `claim_released`, `claim_reported`, `asked`, `answered`, and `became_ready`, in calls of at most 50 seconds, and prints one report per page of events:

```
pd: 2 change(s) on watched issues.
pd-1 commented by local:other
pd-7 claim_reported by local:codex: wrangler d1 execute fails: no such table
```

A report names at most 20 events and then says how many more there are, and stays under 2,000 bytes, because each report wakes an agent and a host truncates a long continuation reason.
The report text of a `claim_reported` event is cut to 120 bytes.
The follower re-reads the watch every round, so a `mark` moves the cursor and edits the id list without a restart.
It advances the cursor in `watch.json` with each report, so one change is reported once.

A read that fails prints one `pd failed: <reason>` line and the follower keeps trying, doubling its wait up to a minute, and prints `pd works again.` when the store answers again.
A reset store or a feed whose retention passed the cursor refuses every later wait, so the follower takes the cursor the refusal names and reports that it failed, which tells the agent that events in between may be missing.
`SIGINT` and `SIGTERM` end it with status 0.

### The race the folder guards

The follower cannot tell the agent's own writes from anyone else's: on a cloud connection every agent of the user writes as one actor, so filtering by actor would drop other agents' work too.
`mark` is the one mechanism instead, as it is in notion-watch and drawio-watch: everything written before a `mark` is already seen.

A `mark` that lands while a wait is open accepted a cursor the page cannot be told apart from.
So the follower reads `watch.json` before the wait and again after it, and drops the page when the file changed, as notion-watch drops a snapshot whose `seen.json` changed during the fetch.
Nothing is lost: the next wait starts from the cursor the `mark` wrote, which reports the events after it.

A change someone else makes between the agent's write and its `mark` is taken as seen. The skill tells the agent to keep that gap short.

## The Stop hook body

Claude Code streams each line a long-running command prints to the agent as a notification, so a follower started once per session wakes an idle session.
A host without such a tool can still run a Stop hook, and `pd watch stop HOST DIR` is its body.
It reads the host's stop event as JSON on standard input, waits from the cursor the last `mark` wrote, and answers in the host's own shape.

1. With no watch in the folder, it allows the stop at once and opens no store and no connection.
2. Otherwise it calls `wait` on the watched ids and kinds, in calls of at most 50 seconds, until an event arrives or the window ends (30 minutes by default, `--wait-minutes 0..120`).
3. On an event it answers "keep going" with the report above as the reason, and moves the cursor past the events it named, so the same change cannot hold the next turn open as well.
4. On no event, an unreachable store, an authentication failure, a damaged watch, any other error, or `SIGINT` or `SIGTERM`, it prints `{}` and allows the stop. It never exits non-zero and never writes to standard error, so a host that shows hook output shows nothing. To see what it would answer, run `pd watch stop HOST DIR < event.json` by hand.

It also allows the stop after 20 continuations in a row for one folder, whatever the store keeps reporting.
It counts only when the host says the stop is already a continuation, and a stop it allows resets the count.
Each host has a cap of its own, and the lower one wins.

### Host formats

| Host | Settings file | Event | Keep going | Allow stop |
|---|---|---|---|---|
| Claude Code | `.claude/settings.json`, `Stop` | `stop_hook_active` | `{"decision":"block","reason":"..."}` | `{}` |
| Codex | `.codex/hooks.json`, `Stop` | `stop_hook_active` | `{"decision":"block","reason":"..."}`; the reason becomes the next prompt | `{}` |
| Cursor | `.cursor/hooks.json`, `stop` | `status`, `loop_count` | `{"followup_message":"..."}` | `{}` |
| Antigravity | `.gemini/config/hooks.json`, `Stop` | `continuationActive` | `{"decision":"continue","reason":"..."}` | `{}` |

Each host's own documentation states these, checked on December 20, 2026:

- Claude Code: the `Stop` event, `stop_hook_active` ("`true` when Claude Code is already continuing as a result of a stop hook"), and `decision: "block"` with `reason` ("Tells Claude why it should continue"). A command hook's `timeout` is in seconds and defaults to 600. Claude Code itself ends the turn after 8 continuations in a row unless `CLAUDE_CODE_STOP_HOOK_BLOCK_CAP` raises that cap. See [Claude Code hooks](https://code.claude.com/docs/en/hooks).
- Codex: the `Stop` event with `cwd` and `stop_hook_active`, and `decision: "block"`, which "tells Codex to continue and automatically creates a new continuation prompt that acts as a new user prompt, using your `reason` as that prompt text". `timeout` is in seconds and defaults to 600. See [Codex hooks](https://learn.chatgpt.com/docs/hooks.md).
- Cursor: the `stop` hook, whose input is `status` and `loop_count` and whose output is `followup_message`, submitted "as the next user message". Its `loop_limit` caps follow-ups per script, 5 by default. See [Cursor hooks](https://cursor.com/docs/hooks).
- Antigravity: the `Stop` event with `continuationActive`, and `decision: "continue"` with `reason`, where "Any other value allows the stop" and an execution failure is logged and ignored. Its hooks file names each hook at the document root; the entry below is named `polylinedb-stop`. See [Antigravity hooks](https://antigravity.google/docs/hooks).

The entry's `timeout` is the wait window plus 120 seconds, because each host cancels a hook at that limit: 1,920 seconds for the default 30-minute window.
The command takes the ordinary connection selectors, so `pd watch stop claude .pd-watch/review --connection work` reads the store the user picked.

```jsonc
// Claude Code, .claude/settings.json in the project
{ "hooks": { "Stop": [{ "hooks": [{ "type": "command", "command": "pd watch stop claude .pd-watch/review", "timeout": 1920 }] }] } }
// Cursor, .cursor/hooks.json in the project
{ "version": 1, "hooks": { "stop": [{ "command": "pd watch stop cursor .pd-watch/review" }] } }
// Antigravity, .gemini/config/hooks.json
{ "polylinedb-stop": { "Stop": [{ "type": "command", "command": "pd watch stop antigravity .pd-watch/review", "timeout": 1920 }] } }
```

A Stop hook belongs at project or plugin scope, where it applies to the work it was written for.
`pd` does not install one, and nothing of this feature is written into the user's global host settings: a hook there would change every session the user starts, including sessions that have nothing to do with pd.

## Limits

- The session must stay open. Nothing here starts a stopped session: a cloud session that has ended is not woken by a change, and a host that is not running has nothing to notify.
- The follower must run where `pd` reaches the store with the connection the watch was marked against. It refuses a watch marked against another store.
- A cloud store pays about one feed read a second for each running follower, because `wait` polls the feed. A local store pays one SQLite read a second.
- A change arrives about a second after it is written, plus the rest of the wait call in flight.
- Writes made during the agent's own turn are not reported, by design; see the race above for the gap that leaves.
- Two sessions that share one folder share one cursor. Give each session its own folder.
- A failure never holds a turn open. A store the Stop hook cannot reach reads exactly like nothing having happened.

See [host lifecycle hooks](host-hooks.md) for the session-start memory hook, which the CLI does install, and [operations](operations.md) for `changes --head`, the feed read a `mark` makes.
