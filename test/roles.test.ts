// Roles on local SQLite: the shared flow, the derived board on a store with no roles, the snapshot 13 round trip,
// and the schema 15 upgrade that adds them. test/roles-d1.integration.ts runs the same flow on workerd D1.
import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { node } from 'solarsql/node';
import { initializeStore, openStore, upgradeStore } from '../src/local-store/index.ts';
import { executeOperation, parseOperation } from '../src/records/index.ts';
import type { Hold, Role } from '../src/records/index.ts';
import { SCHEMA_SQL, SCHEMA_V15_SQL, canonicalSnapshot, convertSnapshotV12, parseSnapshot } from '../src/records/persistence/persistence.ts';
import type { SqlExecutor } from '../src/records/persistence/persistence.ts';
import { runRolesFlow } from './fixtures/roles-flow.ts';
import { measureBoard } from '../scripts/role-board-cost.ts';

function root(t: test.TestContext): string {
  const directory = mkdtempSync(join(tmpdir(), 'pd-roles-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

function freshStore(t: test.TestContext) {
  const location = { directory: join(root(t), 'store') };
  initializeStore(location);
  const store = openStore(location);
  t.after(() => store.close());
  return store;
}

function executor(database: DatabaseSync): SqlExecutor {
  return { reads: node(database), batch: async statements => {
    database.exec('BEGIN IMMEDIATE');
    try { const results = statements.map(({ sql, params }) => ({ rows: database.prepare(sql).all(...params) })); database.exec('COMMIT'); return results; }
    catch (error) { database.exec('ROLLBACK'); throw error; }
  } };
}

test('roles, holds, reports, and the team board on local SQLite', async t => {
  await runRolesFlow(freshStore(t).db);
});

test('a project with no roles answers an empty board, and an absent role is refused', async t => {
  const store = freshStore(t);
  const run = (value: unknown) => executeOperation(store.db, parseOperation(value), 'local:owner');
  const empty = await run({ op: 'role_list', project: 'nothing' });
  assert.ok('team' in empty);
  assert.deepEqual([empty.team.roles, empty.team.more, empty.team.attention],
    [[], false, { unheld: 0, stopped: 0, errored: 0, quiet: 0, waiting: 0 }]);
  assert.ok(empty.team.observed_at > 0);
  await assert.rejects(run({ op: 'role_show', project: 'nothing', slug: 'lead' }), { code: 'role_not_found', status: 404 });
});

test('snapshot 13 keeps every role, receipt, and hold through export and import, and a snapshot 12 converts with none', async t => {
  const source = freshStore(t);
  await runRolesFlow(source.db);
  const exported = source.exportSnapshot();
  assert.equal(exported.version, 14);
  assert.deepEqual([exported.roles.length, exported.role_requests.length, exported.role_holds.length], [4, 4, 5]);
  assert.ok(exported.roles.every(role => role.project === 'owner/roles'));
  assert.ok(exported.role_holds.every(hold => typeof hold.payload === 'string' && JSON.parse(hold.payload).op === 'role_hold'));
  assert.equal(exported.role_holds.filter(hold => hold.ended_at === null).length, 2);

  const destination = freshStore(t);
  const imported = destination.importSnapshot(exported);
  assert.deepEqual([imported.roles, imported.role_requests, imported.role_holds], [4, 4, 5]);
  assert.equal(canonicalSnapshot(destination.exportSnapshot()), canonicalSnapshot(exported));
  const restored = await executeOperation(destination.db, parseOperation({ op: 'role_show', project: 'owner/roles', slug: 'lead' }), 'local:owner');
  assert.ok('role' in restored && 'holder' in restored && 'history' in restored);
  assert.equal((restored.role as Role).title, 'Lead');
  assert.equal((restored.holder as Hold | null)?.ended_at, null);
  assert.equal((restored.history as Hold[]).length, 3, 'every turn at the role comes back');
  const researching = await executeOperation(destination.db, parseOperation({ op: 'role_show', project: 'owner/roles', slug: 'research-1' }), 'local:owner');
  assert.ok('holder' in researching);
  assert.deepEqual([(researching.holder as Hold | null)?.report?.kind, (researching.holder as Hold | null)?.report?.text], ['idle', 'nothing to do']);

  const role = exported.roles[0]!;
  const hold = exported.role_holds[0]!;
  const request = exported.role_requests[0]!;
  for (const broken of [
    { ...role, slug: 'Bad Slug' },
    { ...role, reports_to: role.slug },
    { ...role, version: 0 },
    { ...role, project: 'roles' },
  ]) assert.throws(() => parseSnapshot({ ...exported, roles: [broken, ...exported.roles.slice(1)] }), { code: 'invalid_snapshot' }, JSON.stringify(broken));
  assert.throws(() => parseSnapshot({ ...exported, roles: [role, role] }), { code: 'invalid_snapshot' }, 'one row per role');
  for (const broken of [
    { ...hold, slug: 'absent' },
    { ...hold, project: 'roles' },
    { ...hold, ended_at: null, end_reason: 'a reason without an end' },
    { ...hold, ended_at: '2026-01-01T00:00:00.000Z', end_reason: null },
  ]) assert.throws(() => parseSnapshot({ ...exported, role_holds: [broken, ...exported.role_holds.slice(1)] }), { code: 'invalid_snapshot' }, JSON.stringify(broken));
  const open = exported.role_holds.find(entry => entry.ended_at === null)!;
  assert.throws(() => parseSnapshot({ ...exported, role_holds: [...exported.role_holds, { ...open, hold_id: crypto.randomUUID() }] }), { code: 'invalid_snapshot' },
    'one hold of a role is open at a time');
  assert.throws(() => parseSnapshot({ ...exported, role_requests: [{ ...request, slug: 'absent' }, ...exported.role_requests.slice(1)] }), { code: 'invalid_snapshot' });

  const { roles: _roles, role_requests: _requests, role_holds: _holds, team_work_state: _tws, team_request_counters: _trc, team_requests: _tr, team_knowledge_counters: _tkc, team_knowledge: _tk, team_notifications: _tn, team_read_cursors: _tcur, team_op_receipts: _top, ...rest } = exported;
  const v12 = { ...rest, version: 12 };
  assert.throws(() => parseSnapshot(v12), { code: 'invalid_snapshot' });
  const converted = convertSnapshotV12(v12);
  assert.deepEqual([converted.version, converted.roles, converted.role_requests, converted.role_holds], [14, [], [], []]);
});

test('a populated schema 15 store upgrades to schema 16 with no roles and the canonical DDL, and roles follow', async t => {
  const directory = join(root(t), 'populated'); mkdirSync(directory, { mode: 0o700 });
  const path = join(directory, 'polylinedb.sqlite');
  const legacy = new DatabaseSync(path); legacy.exec(SCHEMA_V15_SQL);
  try {
    await executeOperation(executor(legacy), parseOperation({ op: 'create', prefix: 'ro', request_id: crypto.randomUUID(), tool: 'test', project: 'roles', body: 'Before roles' }), 'local:owner');
    assert.equal(legacy.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name = 'roles'").get()?.n, 0);
  } finally { legacy.close(); }
  chmodSync(path, 0o600);
  assert.throws(() => openStore({ directory }), { code: 'unsupported_schema' }, 'a schema 15 store waits for an explicit upgrade');
  assert.deepEqual([upgradeStore({ directory }).result, upgradeStore({ directory }).version], ['upgraded', 17]);
  const upgraded = new DatabaseSync(path); const reference = new DatabaseSync(':memory:'); reference.exec(SCHEMA_SQL);
  const schema = "SELECT type,name,tbl_name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY name";
  try { assert.deepEqual(upgraded.prepare(schema).all(), reference.prepare(schema).all()); } finally { upgraded.close(); reference.close(); }
  const opened = openStore({ directory }); t.after(() => opened.close());
  const run = (value: unknown) => executeOperation(opened.db, parseOperation(value), 'local:owner');
  const board = await run({ op: 'role_list', project: 'roles' });
  assert.ok('team' in board && board.team.roles.length === 0, 'the upgrade adds no role');
  await run({ op: 'role_put', project: 'roles', slug: 'lead', title: 'Lead', charter: 'Keeps the plan', request_id: crypto.randomUUID() });
  const after = await run({ op: 'role_list', project: 'roles' });
  assert.ok('team' in after);
  assert.deepEqual(after.team.roles.map(row => [row.slug, row.state]), [['lead', 'unheld']]);
});

// The board is one bounded read: a store with ten times the issues and claims must cost it the same.
// scripts/role-board-cost.ts runs the same measurement at the sizes docs/performance.md records.
test('the team board costs the same reads on a small store and on a store ten times its size', async t => {
  const shape = { roles: 4, roleOwned: 4, rounds: 1 };
  const small = await measureBoard({ ...shape, issues: 12, directory: root(t) });
  const large = await measureBoard({ ...shape, issues: 120, directory: root(t) });
  assert.deepEqual([small.reads, small.rows], [large.reads, large.rows], 'the board reads the same statements and rows at both sizes');
  assert.equal(small.bytes, large.bytes, 'the answer names the roles, never the store');
  assert.ok(large.reads <= 8, `the board ran ${large.reads} reads`);
});
