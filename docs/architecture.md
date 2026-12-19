# Architecture

polylinedb stores personal issues for local tools and cloud agents.
The local database and the cloud database are independent stores.
Project memories store current knowledge separately from issue status and discussion.
The [memory decision](adr/0003-project-memory.md) records their version and retrieval contract.

## Operations and storage

The issue module owns validation, SQL, field versions, and conflict results.
The CLI opens SQLite directly through Node.
The Worker adapts the same operations to D1, HTTP, and remote MCP.
Database adapters execute ordered statement lists as one transaction.
They do not expose interactive transactions to the issue module.

Schema triggers record the [change feed](operations.md#change-feed) inside the statement that changes a row.
Each issue, comment, claim, and prerequisite mutation batch writes a `change_writer` row with its actor first and deletes it last.
The triggers record events only while that row exists, so restores, merges, and upgrades record none.
The [change feed decision](adr/0016-change-feed.md) records the sequence, retention, and cursor rules.

The status write also sets or clears `closed_at` and `closed_by` in the same `UPDATE`, so SQLite and D1 keep one closure rule.
The [closure record decision](adr/0018-issue-closure-record.md) records the semantics, the upgrade, and the rollback cost.

Land order is a relation beside prerequisites that never takes part in readiness, start, or close decisions.
One trigger body walks both edge kinds, so a cycle through either kind, or through both, fails in the database on SQLite and D1 alike.
The [land-order decision](adr/0020-land-order.md) records the relation, the handoff warning, and the rollout.

External resources are entries on an issue whose marks only move forward.
The close guard is one SQL condition in the issue write and one rule in the transition, so SQLite, D1, and the transition decide a close the same way.
The [external resources decision](adr/0021-external-resources.md) records the marks, the close guard, and the rollout.

## Dependency direction

The architecture check orders source modules as core, domain, adapter, then entrypoint.
Imports may point toward the core layer or stay within one layer.
The core holds the pure issue and claim decisions.
The domain includes issue and memory behavior, IDs, schemas, queries, and snapshots.
Adapters include SQLite, D1, cloud access, credentials, and local configuration.
The CLI, Worker, repository scripts, and build configuration are entrypoints.

This rule keeps domain behavior independent from storage, authentication, and transport.
The transition module decides issue and claim changes without SQL.
The issue module keeps the ordered SQL statements that both stores run, and a differential test keeps them equal to the transition.
Run `npm exec -- archstrict check` after changing imports or module boundaries.
CI runs `npm run check:architecture`, which checks imports and proves the boundary controls.

The source modules expose capability contracts through these public entries:

| Module | Public entries | Responsibility |
| --- | --- | --- |
| cli | `src/cli.ts` | The `pd` command; one module over the six `src/cli*.ts` files, so command parsing, help, keepalive, diagnostics, and human output stay private to it |
| records | `src/records/index.ts`, `src/records/persistence/persistence.ts` | Commands and domain types; storage ports, row decoding, schemas, and portable snapshots |
| transition | `src/transition/index.ts` | Pure issue, claim, creation, prerequisite, and agent gate decisions that both stores share |
| local-store | `src/local-store/index.ts` | SQLite lifetime, transactions, upgrades, and restoration |
| workspace | `src/workspace/index.ts` | Connection selection and repository settings |
| cloud-client | `src/cloud-client/index.ts` | Authenticated outbound actions; private OAuth, credentials, and transport |
| host-hooks | `src/host-hooks/index.ts` | Host settings and memory retrieval events |
| service | `src/service/index.ts` | HTTP/MCP requests and deployment fetch; private Access verification and D1 adaptation; the `/ui` pages live in `src/service/ui/`, a module of their own whose entry `src/service/ui/index.ts` the Worker entry calls |

Inside records, each record domain is its own directory and its own archstrict module.
Each domain module declares `visibility: "src/records/**"`, so only records files may import it and the rest of pd reads the two public entries above.
Inside records, a domain shows its siblings the files named in its `surface`, such as `issues.ts` and `attention.ts`, and any other file in it is private.
The store stays open to every records file as the shared kernel, and `persistence/schema.ts` reads the `*-sql.ts` files of land-order, posts, items, and roles as a friend to assemble the schema.

| Rank | Directories | Responsibility |
| --- | --- | --- |
| store | `src/records/store/` | Issue rows and their decoding, the SQL executor port, issue ids, errors, the read catalog, and the change log SQL |
| claims | `src/records/claims/` | Claims, the claim guard SQL, the agent write gate, and the handoff |
| domain | `src/records/issues/`, `resources/`, `dependencies/`, `land-order/`, `posts/`, `items/`, `roles/`, `memories/`, `changes/` | One record kind each: its operations, its validation, and its SQL |
| persistence | `src/records/persistence/` | The schema, its frozen past versions, and portable snapshots across every domain |
| operations | `src/records/*.ts` | The operation dispatch and the public entry |

A file may import its own rank or an earlier one, never a later one.
The domains of one rank may import each other, and the cycle check keeps those imports one-way.

The CLI retains its explicit local/cloud branch and closes each local store after execution.
The Worker build uses the service's default fetch entry.
Capability rules restrict public imports to each module's required contracts.
Node and Worker environment tags prevent imports between those hosts.
Run `npm run check:architecture` to verify the graph and deliberate boundary controls.
The [capability decision](adr/0006-capability-boundaries.md) records the module plan and verification limits.
The [issue authority design](issue-authority.md) describes the transition layer and proposes a cloud store with Durable Objects.

Each mutable field has its own version, starting at 1.
An update supplies the observed version for each field it changes.
One conditional SQL UPDATE checks every supplied version and changes every requested field atomically.
A stale version rejects the whole update.
An unrelated field update can still succeed.
Every accepted write increments its field version, even when its value is unchanged.
This protects against a value changing and later returning to its original value.

Comments append independently and do not change issue field versions.
Each memory has one version for its title and body. Updates and deletion require that observed version.
Memory IDs use separate persistent counters, and creation receipts survive memory deletion.
The shared operation dispatcher exposes issue and memory operations to CLI, HTTP, and MCP.
The claim module owns separate ownership aggregates and immutable successful mutation receipts.
Issue status writes compose the ownership predicate with field CAS inside their conditional SQL update.
Session identity, request identity, and the authenticated actor have distinct roles.
Store incarnation binds every proof to the current authority and invalidates imported claim history after restoration.
See [ownership design](adr/0009-issue-ownership.md) for database time, cumulative counters, retry admission, and rollback guarantees.
Mutations are never automatically retried with fresh versions.
After an uncertain network result, read the issue before deciding what to do next.

## Operation policy

The `Operation` union has one typed policy row per operation.
Each row records local read or write access and the current MCP hints.
A new operation without a policy row fails type checking.
The MCP list handler fails if a schema key has no policy row.

The CLI requires an actor from a flag, environment variable, or repository default before it parses a mutation payload.
It maps `ready` and `blocked` to `dependency_worklist` for this check.
The `import` and `upgrade` commands stay in the CLI because they are outside `Operation`.
The CLI keeps its existing unknown-command error.

MCP hints remain separate from local access rules.
Each hint describes the effect of a call, or of a repeated call, on the store.
Reads are read-only. Every mutation except `comment` is idempotent through a request receipt or an observed version.
The policy always sets `openWorldHint` to `false`.
The [MCP hint decision](adr/0014-mcp-operation-hints.md) records the meaning of each hint and how the tests verify it.

## Identity

Local actors provide attribution for a database protected by local filesystem permissions.
Cloud actors come from a verified Cloudflare Access assertion and an explicit actor allowlist.
A caller cannot select its cloud actor through operation arguments.
OAuth credentials stay in the agent host's connector infrastructure.
Cloudflare Managed OAuth handles authorization and refresh.
The Worker verifies the Access assertion before it touches D1.

## Containment and queries

A root ID combines a prefix and a positive integer, such as `pd-42`.
A child ID appends a dot and a positive integer to an epic ID, such as `pd-42.1`.
Each prefix has a root counter, and each parent has a separate child counter.
Prefixes identify numbering namespaces within a store; they do not restrict the mutable project field.
The same ID in two independent stores identifies different records.
The database records the parent for atomic containment checks.
A parent with children must remain an epic.
Closing a parent does not close its children.

Search matches literal, case-sensitive substrings in issue bodies and comments.
List and search order prefixes lexically and each numeric segment numerically.
Pagination does not promise a snapshot across separate requests.

## Number allocation and request replay

An atomic SQL batch increments a persistent counter, inserts the issue, and records the creation request.
SQLite and D1 execute the same statements in one transaction.
The request record holds a caller-supplied UUID, the authenticated actor, the normalized payload, and the issued ID.
An identical request reuses the issue and returns its current state without allocating another number.
Reuse with a different actor or payload fails with a conflict.
Comment IDs remain UUIDs; issue IDs use the numbering scheme above.

Persistent counters retain issued numbers independently of issue rows.
This supports gaps and prevents number reuse after snapshot restoration.
Computing a maximum before insertion would race; deriving it from surviving rows would lose the issued maximum after deletions.
Counters and request records therefore belong in snapshots alongside issues and comments.
There is no merge between independently writable stores, so issue IDs do not need decentralized generation.

## Verification boundary

Local tests exercise actual SQLite files, CLI subprocesses, and signed JWTs.
A local D1 runtime can check binding behavior.
Production D1, Access policy, OAuth refresh, and cloud-host reconnects require deployment and owner authorization.
A local pass does not establish those production results.
