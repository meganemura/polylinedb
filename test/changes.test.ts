// Exercises the change feed on real local stores; test/changes-d1.integration.ts runs the same flow on workerd D1.
import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { DatabaseSync } from 'node:sqlite';
import { node } from 'solarsql/node';
import { initializeStore, openStore, upgradeStore } from '../src/local-store/index.ts';
import { executeOperation, parseOperation } from '../src/records/index.ts';
import { SCHEMA_SQL, SCHEMA_V12_SQL } from '../src/records/persistence/persistence.ts';
import type { SqlExecutor } from '../src/records/persistence/persistence.ts';
import { checkSchema12Upgrade, populateSchema12, runChangeFeedFlow } from './fixtures/change-feed-flow.ts';
import { downgradeToSchema6, withoutChangeWriter } from './fixtures/legacy-schema.ts';

function location(t: test.TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'pd-changes-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const place = { directory: join(root, 'store'), cwd: join(root, 'work') };
  return { place, database_path: initializeStore(place).database_path };
}
const changes = async (db: SqlExecutor, since = 0, incarnation?: string) => {
  const result = await executeOperation(db, parseOperation({ op: 'changes', since, ...(incarnation ? { incarnation } : {}) }), 'reader');
  assert.ok('next_since' in result);
  return result;
};
const created = (project = 'feed') => parseOperation({ op: 'create', prefix: 'cf', request_id: crypto.randomUUID(), tool: 'feed', project, body: 'issue' });

test('change feed records the shared flow on a local SQLite store', async t => {
  const store = openStore(location(t).place);
  try { assert.equal((await runChangeFeedFlow(store.db)).length, 68); }
  finally { store.close(); }
});

test('change feed records nothing for snapshot import or memory writes, and the import starts a new incarnation', async t => {
  const source = openStore(location(t).place);
  const target = openStore(location(t).place);
  try {
    await executeOperation(source.db, created(), 'alice');
    await executeOperation(source.db, parseOperation({ op: 'comment', id: 'cf-1', body: 'before export' }), 'alice');
    const before = await changes(target.db);
    assert.equal(target.importSnapshot(source.exportSnapshot()).result, 'imported');
    const imported = await changes(target.db);
    assert.notEqual(imported.incarnation, before.incarnation);
    assert.deepEqual(imported, { incarnation: imported.incarnation, changes: [], next_since: 0 });
    await executeOperation(target.db, parseOperation({ op: 'memory_create', project: 'feed', prefix: 'cf', request_id: crypto.randomUUID(), title: 'Build', body: 'Run npm test.' }), 'alice');
    assert.deepEqual((await changes(target.db)).changes, []);
    await executeOperation(target.db, parseOperation({ op: 'comment', id: 'cf-1', body: 'after import' }), 'bob');
    assert.deepEqual((await changes(target.db)).changes.map(({ seq, issue_id, kind, actor }) => ({ seq, issue_id, kind, actor })), [{ seq: 1, issue_id: 'cf-1', kind: 'commented', actor: 'bob' }]);
  } finally { source.close(); target.close(); }
});

test('upgrading a schema 6 store adds the canonical change feed DDL, and writes of an earlier release still commit without events', async t => {
  const { place, database_path } = location(t);
  const store = openStore(place);
  try { await executeOperation(store.db, created(), 'alice'); } finally { store.close(); }
  const legacy = new DatabaseSync(database_path); downgradeToSchema6(legacy); legacy.close();
  assert.deepEqual(upgradeStore(place), { result: 'upgraded', version: 16, database_path });
  const schema = "SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY name";
  const upgraded = new DatabaseSync(database_path, { readOnly: true }); const fresh = new DatabaseSync(':memory:'); fresh.exec(SCHEMA_SQL);
  try { assert.deepEqual(upgraded.prepare(schema).all(), fresh.prepare(schema).all()); } finally { upgraded.close(); fresh.close(); }
  const reopened = openStore(place);
  try {
    assert.deepEqual((await changes(reopened.db)).changes, []);
    await executeOperation(reopened.db, parseOperation({ op: 'update', id: 'cf-1', changes: [{ field: 'body', value: 'edited', expected: 1 }] }), 'alice');
    assert.deepEqual((await changes(reopened.db)).changes.map(({ seq, kind, fields }) => ({ seq, kind, fields })), [{ seq: 1, kind: 'updated', fields: ['body'] }]);
    const earlierRelease = withoutChangeWriter(reopened.db);
    await executeOperation(earlierRelease, created(), 'alice');
    await executeOperation(earlierRelease, parseOperation({ op: 'comment', id: 'cf-1', body: 'from a schema 6 Worker' }), 'alice');
    await executeOperation(earlierRelease, parseOperation({ op: 'close', id: 'cf-1', expected: 1 }), 'alice');
    assert.equal((await changes(reopened.db)).next_since, 1);
  } finally { reopened.close(); }
});

test('a populated schema 12 store upgrades to schema 16: every event keeps its seq, and stopped reports follow', async t => {
  const { place, database_path } = location(t);
  rmSync(database_path);
  const legacy = new DatabaseSync(database_path); legacy.exec(SCHEMA_V12_SQL);
  let claim_proof: Awaited<ReturnType<typeof populateSchema12>>; let before: Record<string, unknown>[];
  try {
    const executor: SqlExecutor = { reads: node(legacy), async batch(statements) {
      legacy.exec('BEGIN IMMEDIATE');
      try { const results = statements.map(({ sql, params }) => ({ rows: legacy.prepare(sql).all(...params) })); legacy.exec('COMMIT'); return results; }
      catch (error) { legacy.exec('ROLLBACK'); throw error; }
    } };
    claim_proof = await populateSchema12(executor);
    before = legacy.prepare('SELECT * FROM change_events ORDER BY seq').all().map(row => ({ ...row }));
  } finally { legacy.close(); }
  chmodSync(database_path, 0o600);
  assert.throws(() => openStore(place), { code: 'unsupported_schema' }, 'a schema 12 store waits for an explicit upgrade');
  assert.deepEqual(upgradeStore(place), { result: 'upgraded', version: 16, database_path });
  const schema = "SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY name";
  const upgraded = new DatabaseSync(database_path, { readOnly: true }); const fresh = new DatabaseSync(':memory:'); fresh.exec(SCHEMA_SQL);
  try { assert.deepEqual(upgraded.prepare(schema).all(), fresh.prepare(schema).all()); } finally { upgraded.close(); fresh.close(); }
  const reopened = openStore(place);
  try { await checkSchema12Upgrade(reopened.db, claim_proof, before); } finally { reopened.close(); }
});

test('changes input requires a cursor, a valid incarnation, and known filters', () => {
  const incarnation = 'a'.repeat(32);
  assert.deepEqual(parseOperation({ op: 'changes', since: 0 }), { op: 'changes', since: 0, limit: 50 });
  assert.deepEqual(parseOperation({ op: 'changes', since: 4, incarnation, project: 'feed', issue_ids: ['cf-2', 'cf-1.1'], kinds: ['became_ready'], limit: 100 }),
    { op: 'changes', since: 4, incarnation, project: 'feed', issue_ids: ['cf-2', 'cf-1.1'], kinds: ['became_ready'], limit: 100 });
  for (const [input, message] of [
    [{}, /since/],
    [{ since: -1 }, /since/],
    [{ since: 1.5 }, /since/],
    [{ since: Number.MAX_SAFE_INTEGER + 1 }, /since/],
    [{ since: 1 }, /incarnation is required/],
    [{ since: 1, incarnation: 'A'.repeat(32) }, /incarnation/i],
    [{ since: 0, limit: 0 }, /limit/],
    [{ since: 0, limit: 101 }, /limit/],
    [{ since: 0, kinds: [] }, /kinds/],
    [{ since: 0, kinds: ['reclaimed'] }, /kinds entries/],
    [{ since: 0, kinds: ['created', 'created'] }, /must not repeat/],
    [{ since: 0, issue_ids: ['cf-1', 'cf-1'] }, /must not repeat/],
    [{ since: 0, issue_ids: ['CF-1'] }, /Invalid id/],
    [{ since: 0, issue_ids: Array.from({ length: 51 }, (_, index) => `cf-${index + 1}`) }, /issue_ids/],
    [{ since: 0, project: ' ' }, /project/i],
    [{ since: 0, cursor: 'x' }, /cursor/],
    [{ since: 0, head: 'true' }, /head/],
  ] satisfies [Record<string, unknown>, RegExp][]) assert.throws(() => parseOperation({ op: 'changes', ...input }), { code: 'invalid_input', message }, JSON.stringify(input));
  assert.deepEqual(parseOperation({ op: 'changes', since: 0, head: true }), { op: 'changes', since: 0, limit: 50, head: true });
  assert.throws(() => parseOperation({ op: 'wait', since: 0, timeout: 1, head: true }), { code: 'invalid_input', message: /head/ });
});

test('a head read returns the current cursor and no events, and still checks the cursor', async t => {
  const store = openStore(location(t).place);
  try {
    await executeOperation(store.db, created(), 'alice');
    await executeOperation(store.db, parseOperation({ op: 'comment', id: 'cf-1', body: 'first' }), 'alice');
    const page = await changes(store.db);
    assert.equal(page.changes.length, 2);
    const head = await executeOperation(store.db, parseOperation({ op: 'changes', since: 0, head: true }), 'reader');
    assert.ok('next_since' in head);
    assert.deepEqual(head, { incarnation: page.incarnation, changes: [], next_since: page.next_since });
    // A filter that matches nothing still reports the whole feed's head, so a watcher never starts behind.
    const filtered = await executeOperation(store.db, parseOperation({ op: 'changes', since: 0, head: true, issue_ids: ['cf-9'], kinds: ['commented'], limit: 1 }), 'reader');
    assert.deepEqual(filtered, head);
    await executeOperation(store.db, parseOperation({ op: 'comment', id: 'cf-1', body: 'after the head read' }), 'bob');
    const after = await executeOperation(store.db, parseOperation({ op: 'changes', since: head.next_since, incarnation: head.incarnation, issue_ids: ['cf-1'], kinds: ['commented'] }), 'reader');
    assert.ok('changes' in after);
    assert.deepEqual(after.changes.map(change => [change.seq, change.kind]), [[head.next_since + 1, 'commented']]);
    assert.throws(() => parseOperation({ op: 'changes', since: 1, head: true }), { code: 'invalid_input', message: /incarnation is required/ });
    await assert.rejects(executeOperation(store.db, parseOperation({ op: 'changes', since: 1, head: true, incarnation: 'b'.repeat(32) }), 'reader'), { code: 'incarnation_mismatch' });
    await assert.rejects(executeOperation(store.db, parseOperation({ op: 'changes', since: head.next_since + 99, head: true, incarnation: head.incarnation }), 'reader'), { code: 'invalid_input' });
  } finally { store.close(); }
});

function storeDigest(path: string): string {
  const database = new DatabaseSync(path, { readOnly: true });
  try {
    const tables = database.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all();
    return JSON.stringify(tables.map(table => {
      const name = String(table.name);
      return [name, database.prepare(`SELECT * FROM "${name}"`).all()];
    }));
  } finally { database.close(); }
}

test('wait input requires since and timeout and rejects a defaulted or unknown field', () => {
  const incarnation = 'a'.repeat(32);
  assert.deepEqual(parseOperation({ op: 'wait', since: 0, timeout: 0 }), { op: 'wait', since: 0, timeout: 0 });
  assert.deepEqual(parseOperation({ op: 'wait', since: 4, timeout: 30, incarnation, project: 'feed', issue_ids: ['cf-2'], kinds: ['commented'] }),
    { op: 'wait', since: 4, timeout: 30, incarnation, project: 'feed', issue_ids: ['cf-2'], kinds: ['commented'] });
  for (const [input, message] of [
    [{ since: 0 }, /timeout/],
    [{ timeout: 1 }, /since/],
    [{ since: 0, timeout: -1 }, /timeout/],
    [{ since: 0, timeout: 1.5 }, /timeout/],
    [{ since: 1, timeout: 1 }, /incarnation is required/],
    [{ since: 0, timeout: 1, limit: 1 }, /limit/],
  ] satisfies [Record<string, unknown>, RegExp][]) assert.throws(() => parseOperation({ op: 'wait', ...input }), { code: 'invalid_input', message }, JSON.stringify(input));
});

test('wait returns an existing match without waiting, and a timeout writes nothing and keeps a cursor', async t => {
  const { place, database_path } = location(t);
  const store = openStore(place);
  try {
    await executeOperation(store.db, created(), 'alice');
    const before = storeDigest(database_path);
    const started = Date.now();
    const matched = await executeOperation(store.db, parseOperation({ op: 'wait', since: 0, timeout: 5, kinds: ['created'] }), 'reader');
    assert.ok(Date.now() - started < 500, `existing match took ${Date.now() - started}ms`);
    assert.ok('changes' in matched);
    assert.deepEqual(matched.changes.map(change => change.kind), ['created']);
    const quietStarted = Date.now();
    const quiet = await executeOperation(store.db, parseOperation({ op: 'wait', since: matched.next_since, incarnation: matched.incarnation, timeout: 1, kinds: ['commented'] }), 'reader');
    const quietMs = Date.now() - quietStarted;
    assert.ok('changes' in quiet);
    assert.deepEqual(quiet.changes, []);
    assert.equal(quiet.next_since, matched.next_since);
    assert.equal(quiet.incarnation, matched.incarnation);
    assert.ok(quietMs >= 900 && quietMs < 2000, `timeout of 1 second returned in ${quietMs}ms`);
    assert.equal(storeDigest(database_path), before);
    await executeOperation(store.db, parseOperation({ op: 'comment', id: 'cf-1', body: 'later' }), 'alice');
    const continued = await executeOperation(store.db, parseOperation({ op: 'wait', since: quiet.next_since, incarnation: quiet.incarnation, timeout: 0, kinds: ['commented'] }), 'reader');
    assert.ok('changes' in continued);
    assert.deepEqual(continued.changes.map(change => [change.seq, change.kind]), [[quiet.next_since + 1, 'commented']]);
  } finally { store.close(); }
});

test('a matching commit returns a waiting read within about 2 seconds', async t => {
  const store = openStore(location(t).place);
  try {
    await executeOperation(store.db, created(), 'alice');
    const cursor = await executeOperation(store.db, parseOperation({ op: 'changes', since: 0 }), 'reader');
    assert.ok('next_since' in cursor);
    const pending = executeOperation(store.db, parseOperation({ op: 'wait', since: cursor.next_since, incarnation: cursor.incarnation, timeout: 5, kinds: ['commented'] }), 'reader');
    await delay(50);
    const committedAt = Date.now();
    await executeOperation(store.db, parseOperation({ op: 'comment', id: 'cf-1', body: 'while waiting' }), 'alice');
    const matched = await pending;
    const waitedMs = Date.now() - committedAt;
    assert.ok(waitedMs < 2000, `wait returned ${waitedMs}ms after the comment`);
    assert.ok('changes' in matched);
    assert.deepEqual(matched.changes.map(change => change.kind), ['commented']);
    assert.ok(matched.changes[0] && matched.changes[0].seq > cursor.next_since);
  } finally { store.close(); }
});
