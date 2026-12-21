// Builds synthetic stores for restored-D1 addition tests; each engine supplies its own query and batch ports.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { executeOperation, parseOperation } from '../../src/records/index.ts';
import { executeMemoryOperation, parseMemoryOperation } from '../../src/records/memories/memories.ts';
import { initializeStore, openStore } from '../../src/local-store/index.ts';
import { addConnection, defaultConnection } from '../../src/workspace/index.ts';
import { canonicalSnapshot } from '../../src/records/persistence/persistence.ts';
import type { Snapshot } from '../../src/records/persistence/persistence.ts';
import { snapshotMigration } from '../../scripts/d1-snapshot-store.ts';
import type { Statement } from '../../scripts/d1-additive-merge.ts';
import type { Batch } from '../../scripts/d1-restored-addition.ts';

export type Store = ReturnType<typeof openStore>;

/** The release 0.1.0 operator's restore of one snapshot 3 input into schema 3, from record-release-0.1.0-restore.ts. */
export const legacyRestore: { schema_sql: string; input: unknown; sha256: string; writes: Statement[] } = JSON.parse(readFileSync(new URL('release-0.1.0-restore.json', import.meta.url), 'utf8'));

/** Without posts, the store holds only what a release before posts, items, discovery links, and rename links could write, so a snapshot 10, 9, 8, or 7 input can describe it. */
export async function populate(store: Store, prefix: string, posts = true): Promise<void> {
  const run = (operation: unknown, actor = `${prefix}-author`) => executeOperation(store.db, parseOperation(operation), actor);
  const created = await run({ op: 'create', prefix, request_id: randomUUID(), tool: 'fixture', project: 'synthetic', body: `${prefix} epic 日本語`, type: 'epic' });
  assert.ok('issue' in created);
  const epic = created.issue.id;
  await run({ op: 'update', id: epic, changes: [{ field: 'body', value: `${prefix} revised`, expected: 1 }] }, `${prefix}-editor`);
  await run({ op: 'create', prefix, parent: epic, request_id: randomUUID(), tool: 'fixture', project: 'synthetic', body: `${prefix} child`, ...(posts ? { discovered_from: epic } : {}) });
  await run({ op: 'dependency_add', dependent_id: `${epic}.1`, blocker_id: epic, expected_revision: 1, request_id: randomUUID() });
  await run({ op: 'land_order_add', later_id: `${epic}.1`, earlier_id: epic, expected_revision: 1, request_id: randomUUID() });
  await run({ op: 'resource_add', issue_id: `${epic}.1`, kind: 'worker', name: `${prefix}-api`, expected_revision: 1, request_id: randomUUID() });
  await run({ op: 'resource_update', issue_id: `${epic}.1`, seq: 1, external_id: `${prefix}-api-1`, mark: 'created', expected_revision: 2, request_id: randomUUID() });
  await run({ op: 'comment', id: epic, body: `${prefix} comment` }, `${prefix}-commenter`);
  // The reply sorts before its target by ID, so a restore that inserted comments in ID order would break the reply trigger.
  if (posts) await store.db.batch([
    { sql: "INSERT INTO comments(id,issue_id,body,created_at,created_by,handle,via,reply_to) SELECT ?,issue_id,?,created_at,?,'builder','claude-code opus-5.5 cloud',id FROM comments WHERE issue_id = ?", params: [`00000000${randomUUID().slice(8)}`, `${prefix} reply`, `${prefix}-replier`, epic] },
    { sql: "INSERT INTO stars(comment_id,starrer,handle,actor,created_at) SELECT id,'tester','tester',?,'2026-01-01T00:00:00.000Z' FROM comments WHERE issue_id = ? AND reply_to IS NOT NULL", params: [`${prefix}-starrer`, epic] },
  ]);
  // One answered ask and one open check, so a restore carries both item kinds and an open state.
  if (posts) {
    await run({ op: 'item_add', id: epic, kind: 'ask', text: `${prefix} which way?`, options: ['left', 'right'], recommended: 'left', request_id: randomUUID() });
    await run({ op: 'item_resolve', id: epic, n: 1, to: 'answered', answer: 'left', note: 'keep it' }, `${prefix}-owner`);
    await run({ op: 'item_add', id: epic, kind: 'check', text: `${prefix} tests pass`, request_id: randomUUID() });
    // A renamed project and a renamed key, so a restore and an addition carry the links a rename leaves.
    await run({ op: 'create', prefix, request_id: randomUUID(), tool: 'fixture', project: `${prefix}-old`, body: `${prefix} moved` });
    await run({ op: 'project_rename', from: `${prefix}-old`, to: `${prefix}-new`, prefix: `${prefix}k` }, `${prefix}-owner`);
    // One role with an ended hold and one with an open hold that reported, so a restore carries both shapes of a hold.
    await run({ op: 'role_put', project: 'synthetic', slug: `${prefix}-lead`, title: `${prefix} lead`, charter: `${prefix} keeps the plan`, request_id: randomUUID() });
    await run({ op: 'role_put', project: 'synthetic', slug: `${prefix}-research-1`, title: `${prefix} research`, charter: `${prefix} runs one experiment`, reports_to: `${prefix}-lead`, request_id: randomUUID() });
    const left = randomUUID();
    const ended = await run({ op: 'role_hold', project: 'synthetic', slug: `${prefix}-lead`, session_id: left, agent_label: 'Codex', request_id: randomUUID() }, `${prefix}-lead`);
    assert.ok('hold' in ended);
    await run({ op: 'role_leave', hold_proof: { project: 'synthetic', slug: `${prefix}-lead`, hold_id: ended.hold.hold_id, session_id: left }, reason: 'shift over', request_id: randomUUID() }, `${prefix}-lead`);
    const open = randomUUID();
    const held = await run({ op: 'role_hold', project: 'synthetic', slug: `${prefix}-research-1`, session_id: open, request_id: randomUUID() }, `${prefix}-researcher`);
    assert.ok('hold' in held);
    await run({ op: 'role_report', hold_proof: { project: 'synthetic', slug: `${prefix}-research-1`, hold_id: held.hold.hold_id, session_id: open }, kind: 'waiting', text: 'waiting on the integrator', waiting_on: `${prefix}-lead`, request_id: randomUUID() }, `${prefix}-researcher`);
    await run({ op: 'team_ask', project: 'synthetic', to_role: `${prefix}-lead`, from_role: `${prefix}-research-1`, work_id: `${epic}.1`, body: `${prefix} question`, session_id: open, prefix, request_id: randomUUID() }, `${prefix}-researcher`);
    await run({ op: 'team_update', project: 'synthetic', work_id: `${epic}.1`, role: `${prefix}-research-1`, session_id: open, knowledge: { kind: 'decision', summary: `${prefix} finding` }, prefix, ack_seq: 1, request_id: randomUUID() }, `${prefix}-researcher`);
  }
  const scope = await run({ op: 'claim_show', issue_id: epic });
  assert.ok('claim' in scope);
  const session = randomUUID();
  await run({ op: 'claim_acquire', issue_id: epic, incarnation: scope.claim.store_incarnation, session_id: session, request_id: randomUUID(), agent_label: 'Codex' });
  await run({ op: 'claim_release', claim_proof: { issue_id: epic, incarnation: scope.claim.store_incarnation, session_id: session, generation: 1 }, expected_revision: 1, request_id: randomUUID() });
  const memory = (prefix: string) => executeMemoryOperation(store.db, parseMemoryOperation({ op: 'memory_create', prefix, request_id: randomUUID(), project: 'synthetic', title: `${prefix} title`, body: `${prefix} body` }), `${prefix}-memory-author`);
  const deleted = await memory(prefix);
  assert.ok('memory' in deleted);
  await executeMemoryOperation(store.db, parseMemoryOperation({ op: 'memory_delete', project: 'synthetic', id: deleted.memory.id, expected: 1 }), `${prefix}-memory-editor`);
  await memory(`${prefix}live`);
}

export async function localStore(root: string, name: string, prefix?: string, posts = true): Promise<{ path: string; store: Store }> {
  const location = { directory: join(root, name) };
  const { database_path: path } = initializeStore(location);
  const store = openStore(location);
  if (prefix) await populate(store, prefix, posts);
  return { path, store };
}

/** A null prefix writes an empty store. */
export async function originalInput(root: string, prefix: string | null = 'dst', posts = true): Promise<{ path: string; snapshot: Snapshot }> {
  const name = `original-${prefix ?? 'empty'}`;
  const { store } = await localStore(root, name, prefix ?? undefined, posts);
  try {
    const snapshot = store.exportSnapshot();
    const path = join(root, `${name}.json`);
    writeFileSync(path, JSON.stringify(snapshot));
    return { path, snapshot };
  } finally { store.close(); }
}

/** A SQLite destination that the current restore operator restored from a fresh original input. */
export async function restoredDestination(root: string): Promise<{ original: string; destination: DatabaseSync }> {
  const original = await originalInput(root);
  const made = await localStore(root, 'destination');
  made.store.close();
  const destination = new DatabaseSync(made.path);
  await snapshotMigration(async ({ sql, params }) => destination.prepare(sql).all(...params).map(row => ({ ...row })), original.snapshot,
    createHash('sha256').update(canonicalSnapshot(original.snapshot)).digest('hex')).restore();
  return { original: original.path, destination };
}

export function privateDirectory(root: string, name: string): string {
  const path = join(root, name);
  mkdirSync(path, { mode: 0o700 });
  return path;
}

/** Private connection settings whose user default selects the source store, so routing has one step that tests can observe. */
export function routingEnvironment(root: string, sourcePath: string): NodeJS.ProcessEnv {
  const environment = { XDG_CONFIG_HOME: privateDirectory(root, `config-${randomUUID()}`) };
  addConnection('cloud', { kind: 'cloud', url: 'https://issues.example.invalid' }, environment);
  addConnection('home', { kind: 'local', data_dir: dirname(sourcePath) }, environment);
  defaultConnection('home', environment);
  return environment;
}

export const failingStatement: Statement = { sql: 'INSERT INTO schema_version(version) VALUES (0)', params: [] };

export function failAt(batch: Batch, index: number): Batch {
  return statements => batch(isAddition(statements) ? statements.map((statement, position) => position === index ? failingStatement : statement) : statements);
}

export function loseResponse(batch: Batch, isTarget: (statements: readonly Statement[]) => boolean): Batch {
  let lost = false;
  return async statements => {
    const results = await batch(statements);
    if (!lost && isTarget(statements)) { lost = true; throw new Error('response lost'); }
    return results;
  };
}

export const isAddition = (statements: readonly Statement[]) => statements.some(statement => statement.sql.startsWith('ALTER TABLE'));

/** Triggers can forbid an update or a delete, so the last form copies the row under a new key. Generic statements give every guarded range the same race. */
export function rowChange(table: string, columns: readonly { name: string; type: string; pk: number }[]): string[] {
  const text = columns.filter(column => column.pk === 0 && column.type === 'TEXT').map(column => column.name);
  const target = `rowid = (SELECT max(rowid) FROM ${table})`;
  const names = columns.map(column => column.name);
  const copy = names.map(name => columns.find(column => column.name === name)?.pk === 1 ? `substr(${name}, 1, length(${name}) - 1) || 'z'` : name);
  return [
    ...text.map(column => `UPDATE ${table} SET ${column} = ${column} || 'x' WHERE ${target} AND ${column} IS NOT NULL`),
    `DELETE FROM ${table} WHERE ${target}`,
    `INSERT INTO ${table}(${names.join(', ')}) SELECT ${copy.join(', ')} FROM ${table} WHERE ${target}`,
    // A table whose rows only gain values, such as resource marks, changes by filling an empty column.
    ...text.map(column => `UPDATE ${table} SET ${column} = '2026-01-01T00:00:00.000Z' WHERE ${target} AND ${column} IS NULL`),
  ];
}

export function sqliteBatch(database: DatabaseSync): Batch {
  return async statements => {
    database.exec('BEGIN IMMEDIATE');
    try {
      const results = statements.map(statement => database.prepare(statement.sql).all(...statement.params).map(row => ({ ...row })));
      database.exec('COMMIT');
      return results;
    } catch (error) {
      database.exec('ROLLBACK');
      throw error;
    }
  };
}
