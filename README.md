# polylinedb

polylinedb (polyline database) is a personal issue store for local tools and cloud agents.
Its command is `pd`, and its unscoped npm package name is `polylinedb`.
The CLI selects either one SQLite file outside your working repository or an authenticated cloud connection.
The Cloudflare Worker provides the same operations through HTTP and remote MCP, with D1 as its database.
These are independent stores; polylinedb does not synchronize them.

## Start locally

Use Node.js 24.20 or later in the 24.x line, or Node.js 26.7 or later, with its bundled SQLite 3.53.4 or later.
The CLI refuses Bun, Deno, and a Node build that links an older system SQLite with `unsupported_runtime`.
Install Git and keep it on PATH; the CLI uses it to resolve repository defaults safely.
Install the CLI from npm:

```sh
npm install --global polylinedb
```

Version managers can switch Node when a repository selects another runtime. To keep `pd` on a supported Node version, place a wrapper earlier in `PATH`:

```sh
#!/bin/sh
exec /opt/example/node-24.22.1/bin/node \
  /opt/example/npm-global/lib/node_modules/polylinedb/dist/cli.js "$@"
```

Replace both example paths with the Node binary and installed package entry for your fixed Node version. The package must be installed under that Node version's global npm root.
Run `pd --version` to check the installed package version and the Node runtime that launched it.

Run these commands from your working project:

```sh
pd init --tool compiler --project parser --actor local:owner
pd --actor local:owner create --tool compiler --project parser --body 'Handle empty input'
pd list
pd --help
pd --version
```

Inside Git, initialization saves defaults in Git metadata and creates an external store under the data root's `stores` directory.
The data root is `$XDG_DATA_HOME/polylinedb` when `XDG_DATA_HOME` is absolute, or `~/.local/share/polylinedb` otherwise.
Outside Git, `pd init` initializes that data root without repository defaults.
Use `--data-dir /absolute/external/directory` or `POLYLINEDB_DATA_DIR` to select another directory.
The directory must be outside your current working directory and any enclosing Git repository.
An existing data directory must have mode `0700`; its database must have mode `0600`.
SQLite can create a temporary journal during writes, but the persistent store is `polylinedb.sqlite`.

Commands return JSON by default. Use `--human` for successful `show`, `list`, and `search` reads.
Human output stays plain when standard output is piped. A TTY gets color on fixed headings only when `NO_COLOR` is absent and `TERM` is not `dumb`.
`--human` conflicts with `--json`; place it before `--`.
Set `POLYLINEDB_ACTOR` or pass `--actor` for each mutation.
The actor identifies the caller for local attribution; filesystem permissions control local access.

To read and edit a local store in a browser, run `pd ui`. It serves the same `/ui` pages as the cloud Worker on `http://127.0.0.1:7330/ui` and prints that address as JSON; `--port 0` picks a free port.
The pages write as the selected actor. The server answers only on the loopback address and only to a `Host` that names it, and a write from another site's page is refused.
Dispatch needs the Worker's webhook, so the local pages do not show it. Stop the server with Ctrl-C.
With a cloud connection, `pd ui` prints the Worker's `/ui` address instead.

## Edit an issue

Read the issue before writing, then use the returned field versions:

```sh
pd show ISSUE_ID
pd --actor local:owner update ISSUE_ID --status deferred --expect status=1
pd --actor local:owner comment ISSUE_ID --body 'Reproduced with empty input'
pd --actor local:owner close ISSUE_ID --expected 2
pd --actor local:owner reopen ISSUE_ID --expected 3
```

The example versions assume the issue started at version 1 and each previous command succeeded.
A conflicting update fails as a whole.
Read again and decide whether the proposed edit still applies.
polylinedb does not retry with newer versions automatically.

Version 0.3.0 adds ownership claims with schema 6 without changing these seven ordinary issue fields.
Version 0.2.0 uses schema 5 and does not provide claim commands.
With a matching CLI and store, coordinate ownership with an observed incarnation and caller session:

```sh
pd show ISSUE_ID
pd --actor local:owner claim acquire ISSUE_ID --incarnation OBSERVED_HEX \
  --session-id SESSION_UUID --request-id REQUEST_UUID --agent-label Codex
pd --actor local:owner update ISSUE_ID --status in_progress --expect status=STATUS_VERSION --claim-proof "$PROOF_JSON"
pd --actor local:owner claim renew --claim-proof "$PROOF_JSON" --expected-revision CLAIM_REVISION --request-id RENEW_REQUEST_UUID
pd --actor local:owner claim release --claim-proof "$PROOF_JSON" --expected-revision CLAIM_REVISION --request-id RELEASE_REQUEST_UUID
```

Replace placeholders with observed values and retained lowercase UUIDs.
`OBSERVED_HEX` is `claim.store_incarnation` from `pd show`.
`PROOF_JSON` contains the receipt's `issue_id`, `incarnation`, `session_id`, and `generation`.
`pd --claim-proof` also accepts the whole `claim_receipt` and reads those four fields.
Read field and claim revisions before each new mutation.
After a claim lifecycle starts, status writes require a current proof, and force overrides prerequisites only.
Setting `in_progress` always requires a current proof, unless the issue is an epic.
When you finish work on a claimed issue, run `pd close` with the current status version and claim proof, then run `pd claim release`.
Closing the issue leaves the claim active. Releasing it invalidates the proof you need to close the issue.
See [ownership coordination](docs/claims.md) for deadlines, inspection, handoff, and retry rules.
Give each local agent its own actor with [local agent actors](docs/agent-actors.md).

Schema 7 adds a store-wide change feed.
`pd changes --since 0` lists issue changes in commit order; continue with the returned `next_since` and `incarnation`.
`pd wait --since SEQ --timeout SECONDS` returns when a matching event exists after that cursor, and on timeout it returns no events and the current cursor.
An event names the issue, the kind of change, and the actor, so an agent can follow other agents' work without rereading every issue.
See the [change feed](docs/operations.md#change-feed).

Create an epic with `--type epic`, then create children with `--parent EPIC_ID`.
A root ID looks like `pd-1`; its first child is `pd-1.1`.
Numbers continue from 99 to 100 without a fixed digit count.
Use `--prefix NAME` to select a numbering namespace.
The CLI accepts `pd show 1` as shorthand for `pd show pd-1` with the default prefix.
Closing an epic does not close its children.

Initialization inside Git uses stealth behavior by default; `--stealth` remains accepted.
The external store location and defaults live in Git metadata, shared by linked worktrees.
Use named connections to select a store explicitly; see [connection selection](docs/connections.md).

Create accepts `--request-id UUID` to identify a request across retries.
Reuse that UUID with the same arguments and actor after an uncertain result.
The command returns the existing issue without allocating another number.
When omitted, the CLI generates a new request UUID for that invocation.

```sh
pd list --status deferred --label maintenance
pd list --human --status deferred --label maintenance
pd search 'empty input' --project parser
pd search -- -Werror
pd show ISSUE_ID --human
pd --actor local:owner update ISSUE_ID --body-file ./description.md --expect body=1
```

Search matches literal, case-sensitive text in bodies and comments.
`--body-file -` reads standard input.
See the [operation contract](docs/operations.md) for fields, defaults, pagination, and errors.

## Coordinate as a team

Multiple AI agents and people can share a local-only SQLite store or a cloud Worker using six daily commands:

```sh
pd context --role builder
pd start ISSUE_ID --role builder
pd update ISSUE_ID --role builder --note 'Parser handles literals' --next 'Confirm empty input'
pd ask reviewer --work ISSUE_ID --body 'Should empty input return [] or throw?'
pd handoff ISSUE_ID --role builder --to reviewer --next 'Verify edge cases and close' --evidence '12 tests pass'
pd done ISSUE_ID --role reviewer --result 'Verified' --evidence '18 tests pass'
```

`pd context` returns bounded read-only join and resume state in one call (goals, role, team status, active work, incoming/outgoing requests, active knowledge, unread notifications, and next actions) without marking notifications read.
Every normal team write attaches a short unread notification digest, so agents do not poll or duplicate updates across comment threads.
Ownership transfers only when the recipient runs `pd start` on the handoff request ID, and answering a question never closes the underlying work.
`pd start` holds the work for 30 minutes; run it again to extend, and a replacement takes the work over when the lease of an agent that stopped runs out.
The [team coordination guide](docs/team-coordination.md) covers setup, replacement, moving from comment templates, troubleshooting, and limits, with state transitions, permissions, error codes, and MCP equivalents (`team_context`, `team_start`, `team_update`, `team_ask`, `team_handoff`, `team_done`).

## Use the agent skill

The package includes [the polylinedb skill](skills/polylinedb/SKILL.md) for agents that select, claim, and complete work through MCP.
To take an issue, work beside other agents, and land the work on a shared branch, use the `ticket` skill of the kitchen plugin in [meganemura/agent-plugins](https://github.com/meganemura/agent-plugins).
Copy or symlink the complete `skills/polylinedb` directory into your host's skill directory.
A consumer repository does not carry these skills, so install them on each agent host.
Common user directories are `~/.codex/skills`, `~/.claude/skills`, and `~/.cursor/skills`.
Choose one installed source for each host and reload skill discovery as required by that host.
Keep `pd` available on the agent's PATH.
The skill starts with `pd context` and retrieves project memory with `pd memory context --project PROJECT`.
It repeats memory retrieval after context recovery and uses explicit project filters for shared stores.
Skill discovery does not install lifecycle hooks. Use `pd agent install HOST` for a user-scope adapter.
Lifecycle adapters and revision observations are available from version 0.2.0.
`pd watch mark DIR ISSUE` and `pd watch follow DIR` report a watched issue's changes to an agent that is between turns.
See [project memory](docs/memory.md) and [host lifecycle hooks](docs/host-hooks.md) for retrieval and host support, and [watch issues](docs/watch.md) for the watcher.
See [issue prerequisites](docs/prerequisites.md) for dependency revisions, safe retries, and ready/blocked worklists.
It does not initialize a database during ordinary issue work.

## Use cloud agents

The npm package distributes the CLI, documentation, and agent skill.
Worker deployment requires access to the source repository and a separate Cloudflare setup.
Deploy the Worker behind Cloudflare Access with Managed OAuth.
Connect an agent host to its `/mcp` endpoint through the host's protected connector storage.
Credentials must stay outside prompts, tool arguments, and the agent's readable sandbox.
The Worker accepts a verified Access assertion and uses an explicit actor allowlist.

See [cloud setup and acceptance checks](docs/cloud.md).
Local tests do not establish that a particular cloud host preserves and refreshes OAuth grants across tasks.

For local CLI authentication, select a named cloud connection and run `pd --connection NAME auth login`.
Credentials use macOS Keychain or Linux Secret Service, with no plaintext fallback.
See [CLI authentication](docs/cli-authentication.md) for platform prerequisites, loopback registration, and recovery.

```sh
pd connection add cloud --url https://issues.example.com
pd --connection cloud auth login
pd --connection cloud actor
pd --connection cloud create --tool editor --project sample --body 'Check cloud operations'
pd --connection cloud list --project sample
```

Use the protected origin without `/mcp` when configuring the CLI.
Issue commands use the same fields and expected versions for either connection kind.
Cloud commands derive the actor from authentication and reject `--actor`.
They do not retry mutations after an uncertain response or fall back to local storage.
Import and export remain local commands; use the [D1 migration guide](docs/d1-migration.md) for cloud transfers.
To retain an existing cloud store and change shared repository defaults, use the [local-to-cloud cutover guide](docs/local-cloud-cutover.md).

## Hand work between local and cloud agents

A local investigator can save confirmed facts as project memory and record the remaining work in an issue.
A cloud agent can retrieve both records through MCP, add acceptance cases, and leave an implementation handoff in a comment.
A new local session can read those records through the cloud-connected CLI and continue the work.
Each session selects the same project and reads current versions before changes.
Git carries source changes separately. The shared store carries facts, task state, and discussion.

A synthetic experiment used a small label formatter to check recovery without the original conversation.
Cursor Cloud retrieved the issue and complete project memory through its existing authenticated MCP connection.
It saved acceptance cases and a plan in a comment without additional authentication or source changes.
A fresh local agent received only the store, project, and issue identifiers.
It read the contract and acceptance cases, implemented the formatter, and passed all 11 tests.
It then recorded its result in the same issue, and an independent read verified the comment.
The cloud operator confirmed its host and operations, and a separate local review reran the 11 tests.
This experiment verifies both handoff directions through the shared cloud store.

## Develop

These commands require a source checkout, not the installed npm package.
The development dependencies are pinned in the package manifest and lockfile.

```sh
npm ci --ignore-scripts
npm run typecheck
npm run check:architecture
npm test
npm run test:package
npm run test:d1
npm run test:worker
```

The D1 tests and Worker build need permission to listen on loopback interfaces.
`test:worker` builds and tests the actual bundle in workerd, with D1 and signed test assertions.
The build uses the installed `cf` CLI and produces `.cloudflare/output/v0/`.
It does not deploy the Worker.
The Vite plugin supports `cloudflare.config.ts` through its experimental configuration interface.
The `undici` override selects a security-fixed version for Cloudflare's development tools.
See [dependencies](docs/dependencies.md) for the selection record.
Read queries use solarsql on SQLite and D1; see the [SQL adoption decision](docs/adr/0002-solarsql-reads.md).
After a schema or query edit, run `npm run generate:sql` and commit the generated file.

Read the [architecture](docs/architecture.md), [team coordination contract](docs/team-coordination.md), and [field version decision](docs/adr/0001-field-versions.md).
See [verification](docs/verification.md) for seeded properties, bounded mutation tests, and their measured scope.

## License

MIT. See [LICENSE](LICENSE).

---

[Japanese](README.ja.md)
