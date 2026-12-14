/** Checks the shared store against local workerd D1. It does not validate a production account. */
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { d1Executor } from "../src/service/d1.ts";
import type { D1Like, D1StatementLike } from 'solarsql/d1';
import { executeOperation, parseOperation } from "../src/records/operations.ts";
import { watchedLeases } from "../src/records/index.ts";
import { SCHEMA_STATEMENTS } from "../src/records/persistence/schema.ts";
import { runClaimedListFlow, runShowClaimFlow } from "./fixtures/show-claim-flow.ts";
import { runClosureFlow } from "./fixtures/closure-flow.ts";

const modulePath = process.argv[2];
const { Miniflare } = await import(modulePath ? pathToFileURL(modulePath).href : 'miniflare');
const runtime = new Miniflare({
  workers: [{ config: {
    name: 'polylinedb-test', compatibilityDate: '2026-09-25',
    manifest: { mainModule: 'index.js', modules: {
      'index.js': { type: 'esm', contents: 'export default { fetch() { return new Response("ready"); } }' },
    } },
    env: { DB: { type: 'd1', name: 'polylinedb-test' } },
  } }],
});

try {
  const database = await runtime.getD1Database('DB');
  await database.batch(SCHEMA_STATEMENTS.map(sql => database.prepare(sql)));
  const db = d1Executor(database);
  const run = (operation: unknown) => executeOperation(db, parseOperation(operation), 'test:d1');
  const memoryRequest = { op: 'memory_create', project: 'parser', prefix: 'pd', request_id: crypto.randomUUID(), title: 'D1 fact', body: 'Shared memory contract' };
  const memory = await run(memoryRequest); assert('memory' in memory); assert.equal(memory.memory.id, 'pd-m1');
  assert.deepEqual(await run(memoryRequest), memory);
  const memoryWriters = await Promise.allSettled([
    run({ op: 'memory_update', project: 'parser', id: 'pd-m1', title: 'D1 fact', body: 'First', expected: 1 }),
    run({ op: 'memory_update', project: 'parser', id: 'pd-m1', title: 'D1 fact', body: 'Second', expected: 1 }),
  ]);
  assert.equal(memoryWriters.filter(result => result.status === 'fulfilled').length, 1);
  const memoryLoser = memoryWriters.find(result => result.status === 'rejected');
  assert(memoryLoser?.status === 'rejected'); assert.equal(memoryLoser.reason.code, 'memory_conflict');
  await run({ op: 'memory_delete', project: 'parser', id: 'pd-m1', expected: 2 });
  await assert.rejects(run(memoryRequest), { code: 'memory_deleted' });
  const created = await run({ op: 'create', prefix: 'pd', request_id: crypto.randomUUID(), tool: 'compiler', project: 'parser', body: 'D1 persistence' });
  assert('issue' in created);
  assert.equal(created.issue.body, 'D1 persistence');
  const id = created.issue.id;
  const outcomes = await Promise.allSettled([
    run({ op: 'update', id, changes: [{ field: 'body', expected: 1, value: 'first' }] }),
    run({ op: 'update', id, changes: [{ field: 'body', expected: 1, value: 'second' }] }),
  ]);
  assert.equal(outcomes.filter((result) => result.status === 'fulfilled').length, 1);
  const loser = outcomes.find((result) => result.status === 'rejected');
  assert(loser?.status === 'rejected');
  assert.equal(loser.reason.code, 'conflict');
  await run({ op: 'update', id, changes: [{ field: 'priority', expected: 1, value: 0 }] });
  await assert.rejects(run({ op: 'update', id, changes: [
    { field: 'status', expected: 1, value: 'closed' }, { field: 'body', expected: 1, value: 'stale' },
  ] }), { code: 'conflict' });
  const shown = await run({ op: 'show', id });
  assert('issue' in shown);
  assert.equal(shown.issue.status, 'open');
  assert.equal(shown.issue.priority, 0);
  assert.equal(shown.issue.versions.body, 2);
  await assert.rejects(database.batch([
    database.prepare("UPDATE issues SET body = 'must roll back' WHERE id = ?").bind(id),
    database.prepare('INSERT INTO absent_table VALUES (1)'),
  ]));
  const afterRollback = await run({ op: 'show', id });
  assert('issue' in afterRollback);
  assert.equal(afterRollback.issue.body, shown.issue.body);
  await Promise.all([run({ op: 'comment', id, body: 'alpha' }), run({ op: 'comment', id, body: 'beta' })]);
  const comments = await run({ op: 'show', id });
  assert('comments' in comments);
  assert.deepEqual(comments.comments.map((comment) => comment.body).sort(), ['alpha', 'beta']);
  const largeBody = 'x'.repeat(64000);
  for (let i = 0; i < 34; i++) await run({ op: 'comment', id, body: largeBody });
  const largeThread = await run({ op: 'show', id });
  assert('comments' in largeThread);
  assert.equal(largeThread.comments.length, 36);
  assert.equal(largeThread.comments.filter(comment => comment.body === largeBody).length, 34);
  await run({ op: 'update', id, changes: [{ field: 'labels', value: ['exact', 'quote"slash\\'], expected: 1 }] });
  const filtered = await run({ op: 'search', query: 'alpha', label: 'quote"slash\\', priority: 0 });
  assert('issues' in filtered);
  assert.deepEqual(filtered.issues.map(issue => issue.id), [id]);
  const multibyte = await run({ op: 'comment', id, body: 'あ'.repeat(200) + 'needleD1' + '😀'.repeat(200) });
  assert('comment' in multibyte);
  const located = await run({ op: 'search', query: 'needleD1', with_matches: true });
  assert('matches' in located);
  assert.deepEqual(located.matches, [{ issue_id: id, location: 'comment', comment_id: multibyte.comment.id,
    excerpt: '…' + 'あ'.repeat(24) + 'needleD1' + '😀'.repeat(18) + '…' }]);
  const request = { op: 'create', prefix: 'seq', request_id: crypto.randomUUID(), tool: 't', project: 'p', body: 'retry', type: 'epic' };
  const duplicates = await Promise.all([run(request), run(request), run(request)]);
  assert.deepEqual(duplicates[0], duplicates[1]); assert.deepEqual(duplicates[1], duplicates[2]);
  assert('issue' in duplicates[0]); assert.equal(duplicates[0].issue.id, 'seq-1');
  await run({ op: 'update', id: 'seq-1', changes: [{ field: 'body', expected: 1, value: 'edited' }] });
  const replay = await run(request); assert('issue' in replay); assert.equal(replay.issue.body, 'edited');
  await assert.rejects(run({ ...request, body: 'different' }), { code: 'request_conflict', status: 409 });
  await assert.rejects(executeOperation(db, parseOperation(request), 'other'), { code: 'request_conflict', status: 409 });
  const distinct = await Promise.all(Array.from({ length: 4 }, () => run({ ...request, request_id: crypto.randomUUID() })));
  assert.deepEqual(distinct.map(value => { assert('issue' in value); return value.issue.id; }).sort(), ['seq-2', 'seq-3', 'seq-4', 'seq-5']);
  await database.batch([
    database.prepare('INSERT INTO counters(scope,last_number) VALUES (?,?)').bind('seq-1', 98),
    database.prepare('UPDATE counters SET last_number = 98 WHERE scope = ?').bind('seq'),
  ]);
  for (const parent of [undefined, 'seq-1']) {
    for (const number of [99, 100]) {
      const next = await run({ ...request, request_id: crypto.randomUUID(), ...(parent ? { parent } : {}) });
      assert('issue' in next); assert.equal(next.issue.id, parent ? `${parent}.${number}` : `seq-${number}`);
    }
  }
  const page = await run({ op: 'list', after: 'seq-1', limit: 3 }); assert('issues' in page);
  assert.deepEqual(page.issues.map(issue => issue.id), ['seq-1.99', 'seq-1.100', 'seq-2']);
  const nextPage = await run({ op: 'list', after: page.next_cursor, limit: 10 }); assert('issues' in nextPage);
  assert.deepEqual(nextPage.issues.map(issue => issue.id), ['seq-3', 'seq-4', 'seq-5', 'seq-99', 'seq-100']);
  await database.prepare('INSERT INTO counters(scope,last_number) VALUES (?,?)').bind('full', Number.MAX_SAFE_INTEGER).run();
  await assert.rejects(run({ ...request, prefix: 'full', request_id: crypto.randomUUID() }), { code: 'counter_exhausted', status: 409 });
  await runShowClaimFlow(run);
  const stuckLease = (await watchedLeases(db, 101)).find(row => row.issue.body === 'Read then claim');
  assert.deepEqual([stuckLease?.claim.state, stuckLease?.run.state, stuckLease?.run.last?.text], ['active', 'errored', 'wrangler d1 execute fails: no such table'], 'the Stuck lease read joins the newest report on D1');
  await runClosureFlow(run, 'test:d1');
  await runClaimedListFlow(run, (statement, ...params) => db.batch([{ sql: statement, params }]));
  const trips: string[] = [];
  let failNextBatch = false;
  const watch = (statement: D1StatementLike): D1StatementLike => new Proxy(statement, { get(target, key) {
    if (key === 'bind') return (...values: unknown[]) => watch(target.bind(...values));
    if (key === 'all') return () => { trips.push('all'); return target.all(); };
    const value: unknown = Reflect.get(target, key, target); return typeof value === 'function' ? value.bind(target) : value;
  } });
  const watched: D1Like = {
    prepare: sql => watch(database.prepare(sql)),
    batch: statements => {
      trips.push(`batch ${statements.length}`);
      if (failNextBatch) { failNextBatch = false; return Promise.reject(new Error('D1 batch failed')); }
      return database.batch(statements);
    },
  };
  const tripping = d1Executor(watched);
  const readTogether = () => Promise.all([
    executeOperation(tripping, parseOperation({ op: 'show', id }), 'test:d1'),
    executeOperation(tripping, parseOperation({ op: 'list', limit: 2 }), 'test:d1'),
    executeOperation(tripping, parseOperation({ op: 'search', query: 'D1', limit: 2 }), 'test:d1'),
  ]);
  // A claim inspection carries the store clock in seconds, which may tick between the two reads.
  const settled = (value: unknown) => JSON.parse(JSON.stringify(value), (key, field) => key === 'observed_at' ? undefined : field);
  const apart = [await run({ op: 'show', id }), await run({ op: 'list', limit: 2 }), await run({ op: 'search', query: 'D1', limit: 2 })];
  assert.deepEqual(settled(await readTogether()), settled(apart));
  // Each operation reads the current keys beside its own read, so three operations send six statements in the one trip.
  assert.equal(trips[0], 'batch 6', `reads started together share one D1 trip: ${trips.join(', ')}`);
  trips.length = 0; failNextBatch = true;
  assert.deepEqual(settled(await readTogether()), settled(apart));
  assert.deepEqual(trips.slice(0, 7), ['batch 6', 'all', 'all', 'all', 'all', 'all', 'all'], 'a failed shared trip answers each read on its own');
  trips.length = 0;
  const [shownBeside, stale] = await Promise.allSettled([
    executeOperation(tripping, parseOperation({ op: 'show', id }), 'test:d1'),
    executeOperation(tripping, parseOperation({ op: 'update', id, changes: [{ field: 'body', expected: 1, value: 'stale' }] }), 'test:d1'),
  ]);
  assert.equal(shownBeside.status, 'fulfilled', 'a read sharing a call with a failing write still answers');
  assert(stale.status === 'rejected'); assert.equal(stale.reason.code, 'conflict');
  assert.deepEqual(settled(await run({ op: 'show', id })), settled(apart[0]), 'the failed write committed nothing');
  process.stdout.write('PASS: local workerd D1 persistence, shared read trips and their fallback, CAS, rollback, comments, show claim inspection, claim reports and the run they set, the list claimed filter over every claim state, close/reopen closure records, parallel allocation, request replay/conflicts, child numbering, 99→100, natural pagination, and counter exhaustion\n');
} finally { await runtime.dispose(); }
