// Runs one command sequence against a fresh store and checks each change event; local SQLite and workerd D1 run the same flow.
import assert from 'node:assert/strict';
import { executeOperation, parseOperation } from '../../src/records/index.ts';
import type { ChangesResult } from '../../src/records/index.ts';
import { CHANGE_RETENTION } from '../../src/records/store/changes-sql.ts';
import { ROTATE_MEMORY_IDENTITY_SQL } from '../../src/records/persistence/persistence.ts';
import type { SqlExecutor } from '../../src/records/persistence/persistence.ts';

export type LoggedChange = { seq: number; issue_id: string; kind: string; fields: string[]; actor: string };
type Expected = [issue_id: string, kind: string, fields?: string[], actor?: string];

const bobSession = '00000000-0000-4000-8000-0000000000b0';
const aliceSession = '00000000-0000-4000-8000-0000000000a0';
const otherIncarnation = 'f'.repeat(32);

export async function runChangeFeedFlow(db: SqlExecutor): Promise<LoggedChange[]> {
  const run = (value: unknown, actor = 'alice') => executeOperation(db, parseOperation(value), actor);
  const sql = async (statement: string, ...params: (string | number | null)[]) => (await db.batch([{ sql: statement, params }]))[0]?.rows ?? [];
  const now = async () => Number((await sql('SELECT CAST(unixepoch() AS INTEGER) AS now'))[0]?.now);
  const latest = async () => Number((await sql('SELECT COALESCE(MAX(seq), 0) AS seq FROM change_events'))[0]?.seq);
  const writerRows = async () => (await sql('SELECT * FROM change_writer')).length;
  const read = async (value: Record<string, unknown>): Promise<ChangesResult> => {
    const result = await run({ op: 'changes', ...value });
    assert.ok('next_since' in result);
    return result;
  };
  const incarnation = (await read({ since: 0 })).incarnation;
  const log: LoggedChange[] = [];

  async function records(expected: Expected[], action: () => Promise<unknown>): Promise<void> {
    const before = await latest(); const from = await now();
    await action();
    const to = await now();
    const page = await read({ since: before, incarnation, limit: 100 });
    for (const change of page.changes) {
      assert.equal(change.incarnation, incarnation);
      assert.ok(change.occurred_at >= from && change.occurred_at <= to, `occurred_at ${change.occurred_at} is database time`);
    }
    const wanted = expected.map(([issue_id, kind, fields = [], actor = 'alice'], index) => ({ seq: before + index + 1, issue_id, kind, fields, actor }));
    assert.deepEqual(page.changes.map(({ seq, issue_id, kind, fields, actor }) => ({ seq, issue_id, kind, fields, actor })), wanted);
    assert.equal(page.next_since, before + expected.length);
    assert.equal(await writerRows(), 0);
    log.push(...wanted);
  }
  async function silent(action: () => Promise<unknown>, code?: string): Promise<void> {
    const before = await latest();
    if (code === undefined) await action(); else await assert.rejects(action, { code });
    assert.equal(await latest(), before, code ? `rejected ${code} recorded no event` : 'the write recorded no event');
    assert.equal(await writerRows(), 0);
  }
  const create = (prefix: string, body: string, project = 'feed', actor = 'alice') => {
    const command = { op: 'create', prefix, request_id: crypto.randomUUID(), tool: 'feed', project, body };
    return { command, run: () => run(command, actor) };
  };
  const edge = (op: 'dependency_add' | 'dependency_remove', dependent_id: string, blocker_id: string, expected_revision: number) =>
    ({ op, dependent_id, blocker_id, expected_revision, request_id: crypto.randomUUID() });

  async function claimFor(issue_id: string, actor = 'alice', session_id = aliceSession) {
    let generation = 0;
    await records([[issue_id, 'claim_acquired', [], actor]], async () => {
      const result = await run({ op: 'claim_acquire', issue_id, incarnation, session_id, request_id: crypto.randomUUID(), ttl: 600 }, actor);
      assert.ok('claim_receipt' in result); generation = result.claim_receipt.generation;
    });
    return { issue_id, incarnation, session_id, generation };
  }

  const first = create('cf', 'dependent');
  await records([['cf-1', 'created']], first.run);
  await records([['cf-2', 'created']], create('cf', 'first blocker').run);
  await records([['cf-3', 'created', [], 'bob']], create('cf', 'second blocker', 'other', 'bob').run);
  await silent(first.run);
  await silent(() => run({ ...first.command, body: 'not the same issue' }), 'request_conflict');
  await silent(() => run({ ...first.command, request_id: crypto.randomUUID(), parent: 'cf-99' }), 'not_found');

  const firstEdge = edge('dependency_add', 'cf-1', 'cf-2', 1);
  await records([['cf-1', 'dependency_added']], () => run(firstEdge));
  await records([['cf-1', 'dependency_added']], () => run(edge('dependency_add', 'cf-1', 'cf-3', 2)));
  await silent(() => run(firstEdge));
  await silent(() => run({ ...firstEdge, expected_revision: 99 }), 'dependency_request_conflict');
  await silent(() => run(edge('dependency_add', 'cf-2', 'cf-1', 1)), 'dependency_cycle');
  await silent(() => run(edge('dependency_add', 'cf-1', 'cf-2', 1)), 'dependency_conflict');
  await silent(() => run(edge('dependency_add', 'cf-1', 'cf-2', 3)));
  await silent(() => run({ op: 'close', id: 'cf-1', expected: 1 }), 'dependency_blocked');

  await records([['cf-1', 'updated', ['body', 'priority']]], () => run({ op: 'update', id: 'cf-1', changes: [{ field: 'priority', value: 1, expected: 1 }, { field: 'body', value: 'dependent v2', expected: 1 }] }));
  await silent(() => run({ op: 'update', id: 'cf-1', changes: [{ field: 'body', value: 'stale', expected: 1 }] }), 'conflict');
  await records([['cf-1', 'updated', ['body']]], () => run({ op: 'update', id: 'cf-1', changes: [{ field: 'body', value: 'dependent v2', expected: 2 }] }));
  const started = await claimFor('cf-2', 'bob', bobSession);
  await records([['cf-2', 'status_changed', ['status', 'priority'], 'bob']], () => run({ op: 'update', id: 'cf-2', changes: [{ field: 'status', value: 'in_progress', expected: 1 }, { field: 'priority', value: 0, expected: 1 }], claim_proof: started }, 'bob'));
  await records([['cf-2', 'status_changed', ['status'], 'bob']], () => run({ op: 'close', id: 'cf-2', expected: 2, claim_proof: started }, 'bob'));

  const acquire = { op: 'claim_acquire', issue_id: 'cf-3', incarnation, session_id: bobSession, request_id: crypto.randomUUID(), ttl: 600 };
  let generation = 0;
  await records([['cf-3', 'claim_acquired', [], 'bob']], async () => {
    const result = await run(acquire, 'bob'); assert.ok('claim_receipt' in result); generation = result.claim_receipt.generation;
  });
  const claim_proof = { issue_id: 'cf-3', incarnation, session_id: bobSession, generation };
  await silent(() => run(acquire, 'bob'));
  await silent(() => run({ ...acquire, agent_label: 'Pat' }, 'bob'), 'claim_request_conflict');
  await silent(() => run({ ...acquire, session_id: aliceSession, request_id: crypto.randomUUID() }), 'claim_conflict');
  await silent(() => run({ op: 'claim_renew', claim_proof, expected_revision: 1, request_id: crypto.randomUUID(), ttl: 600 }, 'bob'));
  await records([['cf-3', 'status_changed', ['status'], 'bob'], ['cf-1', 'became_ready', [], 'bob']], () => run({ op: 'close', id: 'cf-3', expected: 1, claim_proof }, 'bob'));
  await records([['cf-3', 'status_changed', ['status'], 'bob']], () => run({ op: 'close', id: 'cf-3', expected: 2, claim_proof }, 'bob'));
  const release = { op: 'claim_release', claim_proof, expected_revision: 2, request_id: crypto.randomUUID() };
  await records([['cf-3', 'claim_released', [], 'bob']], () => run(release, 'bob'));
  await silent(() => run(release, 'bob'));

  await records([['cf-1', 'commented']], () => run({ op: 'comment', id: 'cf-1', body: 'ready now' }));
  await silent(() => run({ op: 'comment', id: 'cf-99', body: 'missing' }), 'not_found');

  for (const [id, body] of [['cf-4', 'forced'], ['cf-5', 'open blocker'], ['cf-6', 'waits on forced']]) await records([[id, 'created']], create('cf', body).run);
  await records([['cf-4', 'dependency_added']], () => run(edge('dependency_add', 'cf-4', 'cf-5', 1)));
  await records([['cf-6', 'dependency_added']], () => run(edge('dependency_add', 'cf-6', 'cf-4', 1)));
  await records([['cf-6', 'dependency_added']], () => run(edge('dependency_add', 'cf-6', 'cf-2', 2)));
  await records([['cf-4', 'status_changed', ['status']], ['cf-6', 'became_ready'], ['cf-4', 'commented']], () => run({ op: 'close', id: 'cf-4', expected: 1, force: true, reason: 'Accepted exception' }));
  await records([['cf-6', 'dependency_removed']], () => run(edge('dependency_remove', 'cf-6', 'cf-2', 3)));
  await records([['cf-4', 'dependency_removed']], () => run(edge('dependency_remove', 'cf-4', 'cf-5', 2)));
  await silent(() => run(edge('dependency_remove', 'cf-4', 'cf-5', 3)));
  await records([['cf-4', 'status_changed', ['status']]], () => run({ op: 'reopen', id: 'cf-4', expected: 2 }));

  await records([['cf-7', 'created']], create('cf', 'loses its blocker').run);
  await records([['cf-7', 'dependency_added']], () => run(edge('dependency_add', 'cf-7', 'cf-5', 1)));
  await records([['cf-7', 'dependency_removed'], ['cf-7', 'became_ready']], () => run(edge('dependency_remove', 'cf-7', 'cf-5', 2)));
  for (const [id, body] of [['cf-8', 'shared blocker'], ['cf-9', 'first waiter'], ['cf-10', 'second waiter']]) await records([[id, 'created']], create('cf', body).run);
  await records([['cf-10', 'dependency_added']], () => run(edge('dependency_add', 'cf-10', 'cf-8', 1)));
  await records([['cf-9', 'dependency_added']], () => run(edge('dependency_add', 'cf-9', 'cf-8', 1)));
  await records([['cf-8', 'status_changed', ['status']], ['cf-9', 'became_ready'], ['cf-10', 'became_ready']], () => run({ op: 'close', id: 'cf-8', expected: 1 }));
  await records([['cf-7', 'updated', ['project', 'labels']]], () => run({ op: 'update', id: 'cf-7', changes: [{ field: 'labels', value: ['moved'], expected: 1 }, { field: 'project', value: 'other', expected: 1 }] }));

  // A deferred or in_progress blocker is still active. Only an open dependent becomes ready.
  await records([['cf-11', 'created']], create('cf', 'deferred blocker').run);
  await records([['cf-12', 'created']], create('cf', 'waits on deferred').run);
  await records([['cf-11', 'status_changed', ['status']]], () => run({ op: 'update', id: 'cf-11', changes: [{ field: 'status', value: 'deferred', expected: 1 }] }));
  await records([['cf-12', 'dependency_added']], () => run(edge('dependency_add', 'cf-12', 'cf-11', 1)));
  await records([['cf-13', 'created']], create('cf', 'second active blocker').run);
  await records([['cf-12', 'dependency_added']], () => run(edge('dependency_add', 'cf-12', 'cf-13', 2)));
  await records([['cf-13', 'status_changed', ['status']]], () => run({ op: 'close', id: 'cf-13', expected: 1 }));
  await records([['cf-11', 'status_changed', ['status']], ['cf-12', 'became_ready']], () => run({ op: 'close', id: 'cf-11', expected: 2 }));
  await records([['cf-14', 'created']], create('cf', 'in progress blocker').run);
  await records([['cf-15', 'created']], create('cf', 'waits on progress').run);
  const progress = await claimFor('cf-14');
  await records([['cf-14', 'status_changed', ['status']]], () => run({ op: 'update', id: 'cf-14', changes: [{ field: 'status', value: 'in_progress', expected: 1 }], claim_proof: progress }));

  // Only a report that says the work stopped records an event, and the event carries the report's kind and line.
  const report = (kind: string, text: string) => ({ op: 'claim_report', claim_proof: progress, kind, text, request_id: crypto.randomUUID() });
  const reportsFrom = await latest();
  await silent(() => run(report('working', 'running the suite')));
  const blocked = report('blocked', 'waiting for the owner to pick a schema');
  await records([['cf-14', 'claim_reported']], () => run(blocked));
  await silent(() => run(blocked));
  await silent(() => run({ ...blocked, text: 'another line' }), 'claim_request_conflict');
  await silent(() => run(report('error', 'not the holder'), 'bob'), 'claim_conflict');
  await silent(() => run({ ...report('error', 'a lease that is not held'), claim_proof: { ...progress, session_id: bobSession } }), 'claim_conflict');
  const errored = report('error', 'wrangler d1 execute fails: no such table');
  await records([['cf-14', 'claim_reported']], () => run(errored));
  await silent(() => run(report('done', 'handing off')));
  const woke = await run({ op: 'wait', since: reportsFrom, incarnation, issue_ids: ['cf-14'], kinds: ['claim_reported'], timeout: 0 });
  assert.ok('next_since' in woke);
  assert.deepEqual(woke.changes.map(({ kind, fields, report }) => ({ kind, fields, report })), [
    { kind: 'claim_reported', fields: [], report: { kind: 'blocked', text: blocked.text } },
    { kind: 'claim_reported', fields: [], report: { kind: 'error', text: errored.text } },
  ], 'a waiter on claim_reported wakes with each stopped report');
  await records([['cf-15', 'dependency_added']], () => run(edge('dependency_add', 'cf-15', 'cf-14', 1)));
  await records([['cf-15', 'dependency_removed'], ['cf-15', 'became_ready']], () => run(edge('dependency_remove', 'cf-15', 'cf-14', 2)));
  await records([['cf-16', 'created']], create('cf', 'started while blocked').run);
  await records([['cf-17', 'created']], create('cf', 'blocks the started issue').run);
  await records([['cf-16', 'dependency_added']], () => run(edge('dependency_add', 'cf-16', 'cf-17', 1)));
  const forced = await claimFor('cf-16');
  await records([['cf-16', 'status_changed', ['status']], ['cf-16', 'commented']], () => run({ op: 'update', id: 'cf-16', changes: [{ field: 'status', value: 'in_progress', expected: 1 }], force: true, reason: 'Started despite the blocker', claim_proof: forced }));
  await records([['cf-17', 'status_changed', ['status']]], () => run({ op: 'close', id: 'cf-17', expected: 1 }));

  const lapse = { op: 'claim_acquire', issue_id: 'cf-5', incarnation, session_id: aliceSession, request_id: crypto.randomUUID(), ttl: 600 };
  await records([['cf-5', 'claim_acquired']], () => run(lapse));
  const held = await latest();
  await sql('UPDATE issue_claims SET acquired_at = unixepoch() - 10, changed_at = unixepoch() - 10, expires_at = unixepoch() - 1 WHERE issue_id = ?', 'cf-5');
  const lapsed = await run({ op: 'claim_show', issue_id: 'cf-5' });
  assert.ok('claim' in lapsed && lapsed.claim.state === 'expired', 'a past deadline is expired at read time');
  assert.equal(await latest(), held, 'a lapsed lease recorded no event');
  assert.deepEqual((await read({ since: held, incarnation })).changes, []);
  assert.equal(await writerRows(), 0);

  const end = await latest();
  assert.deepEqual(log.map(change => change.seq), Array.from({ length: end }, (_, index) => index + 1));
  async function pages(filters: Record<string, unknown>, limit: number): Promise<number[]> {
    const seen: number[] = []; let since = 0;
    for (let reads = 0; reads <= end; reads++) {
      const page = await read({ ...filters, since, incarnation, limit });
      assert.ok(page.changes.length <= limit);
      seen.push(...page.changes.map(change => change.seq));
      if (page.next_since === end) return seen;
      assert.equal(page.changes.length, limit);
      assert.equal(page.next_since, page.changes.at(-1)?.seq);
      since = page.next_since;
    }
    return assert.fail('paging did not finish');
  }
  const filtered: [Record<string, unknown>, (change: LoggedChange) => boolean][] = [
    [{}, () => true],
    [{ project: 'other' }, change => change.issue_id === 'cf-3' || change.issue_id === 'cf-7'],
    [{ kinds: ['became_ready'] }, change => change.kind === 'became_ready'],
    [{ kinds: ['claim_reported'] }, change => change.kind === 'claim_reported'],
    [{ issue_ids: ['cf-4', 'cf-1'] }, change => change.issue_id === 'cf-1' || change.issue_id === 'cf-4'],
    [{ project: 'feed', kinds: ['status_changed', 'commented'] }, change => change.issue_id !== 'cf-3' && change.issue_id !== 'cf-7' && (change.kind === 'status_changed' || change.kind === 'commented')],
  ];
  for (const [filters, keep] of filtered) {
    const wanted = log.filter(keep).map(change => change.seq);
    for (const limit of [1, 2, 3, 7, end - 1, end, 100]) assert.deepEqual(await pages(filters, limit), wanted, `${JSON.stringify(filters)} with limit ${limit}`);
  }
  const page = await read({ since: 0, limit: 100 });
  assert.deepEqual(page.changes.map(({ seq, issue_id, kind, fields, actor }) => ({ seq, issue_id, kind, fields, actor })), log);
  assert.deepEqual(await read({ since: end, incarnation }), { incarnation, changes: [], next_since: end });

  // A head read answers with the cursor a reader would reach by paging to the end, and reads no event whatever the filters and limit ask for.
  assert.deepEqual(await read({ since: 0, head: true }), { incarnation, changes: [], next_since: end });
  assert.deepEqual(await read({ since: end, incarnation, head: true, limit: 100, kinds: ['created'], issue_ids: ['cf-1'] }), { incarnation, changes: [], next_since: end });
  await assert.rejects(read({ since: end + 1, incarnation, head: true }), { code: 'invalid_input', status: 400, details: undefined });
  await assert.rejects(read({ since: 3, incarnation: otherIncarnation, head: true }), { code: 'incarnation_mismatch', status: 409, details: { incarnation, next_since: end } });

  await assert.rejects(read({ since: 1 }), { code: 'invalid_input', message: /incarnation is required/ });
  await assert.rejects(read({ since: end + 1, incarnation }), { code: 'invalid_input', status: 400, details: undefined });
  await assert.rejects(read({ since: 3, incarnation: otherIncarnation }), { code: 'incarnation_mismatch', status: 409, details: { incarnation, next_since: end } });
  await assert.rejects(read({ since: 0, incarnation: otherIncarnation }), { code: 'incarnation_mismatch', details: { incarnation, next_since: end } });

  const racing = await Promise.all(Array.from({ length: 4 }, () => create('race', 'concurrent').run()));
  assert.equal(racing.length, 4);
  const raced = await read({ since: end, incarnation, kinds: ['created'] });
  assert.deepEqual(raced.changes.map(change => change.seq), [end + 1, end + 2, end + 3, end + 4]);
  assert.deepEqual(raced.changes.map(change => change.issue_id).sort(), ['race-1', 'race-2', 'race-3', 'race-4']);

  const boundary = end + 4;
  await sql(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?)
    INSERT INTO change_events(issue_id, kind, fields_json, occurred_at, actor) SELECT 'cf-1', 'commented', '[]', unixepoch(), 'retention' FROM n`, CHANGE_RETENTION);
  const retained = (await sql('SELECT COUNT(*) AS count, MIN(seq) AS oldest, MAX(seq) AS newest FROM change_events'))[0];
  assert.deepEqual({ ...retained }, { count: CHANGE_RETENTION, oldest: boundary + 1, newest: boundary + CHANGE_RETENTION });
  assert.equal((await read({ since: boundary, incarnation, limit: 1 })).changes[0]?.seq, boundary + 1);
  await assert.rejects(read({ since: boundary - 1, incarnation }), { code: 'cursor_expired', status: 409, details: { incarnation, next_since: boundary + CHANGE_RETENTION } });
  await records([['cf-1', 'commented']], () => run({ op: 'comment', id: 'cf-1', body: 'pushes the window' }));
  await assert.rejects(read({ since: boundary, incarnation }), { code: 'cursor_expired', details: { incarnation, next_since: boundary + CHANGE_RETENTION + 1 } });
  await assert.rejects(read({ since: 0 }), { code: 'cursor_expired' });

  await sql(ROTATE_MEMORY_IDENTITY_SQL);
  const rotated = await read({ since: 0 });
  assert.notEqual(rotated.incarnation, incarnation);
  assert.deepEqual(rotated, { incarnation: rotated.incarnation, changes: [], next_since: 0 });
  await assert.rejects(read({ since: 5, incarnation }), { code: 'incarnation_mismatch', details: { incarnation: rotated.incarnation, next_since: 0 } });
  await run({ op: 'comment', id: 'cf-2', body: 'after rotation' });
  const restarted = await read({ since: 0, incarnation: rotated.incarnation });
  assert.deepEqual(restarted.changes.map(({ seq, issue_id, kind }) => ({ seq, issue_id, kind })), [{ seq: 1, issue_id: 'cf-2', kind: 'commented' }]);
  return log;
}

type ClaimProof = { issue_id: string; incarnation: string; session_id: string; generation: number };
/** Writes events into a schema 12 store, and a stopped report that schema 12 does not record, so the upgrade has events a reader's cursor already holds. */
export async function populateSchema12(db: SqlExecutor): Promise<ClaimProof> {
  const run = (value: unknown) => executeOperation(db, parseOperation(value), 'alice');
  const created = await run({ op: 'create', prefix: 'up', request_id: crypto.randomUUID(), tool: 'feed', project: 'feed', body: 'before reports' });
  assert.ok('issue' in created);
  const incarnation = String((await db.batch([{ sql: 'SELECT incarnation FROM memory_store_identity', params: [] }]))[0]?.rows[0]?.incarnation);
  const acquired = await run({ op: 'claim_acquire', issue_id: created.issue.id, incarnation, session_id: aliceSession, request_id: crypto.randomUUID() });
  assert.ok('claim_receipt' in acquired);
  const claim_proof = { issue_id: created.issue.id, incarnation, session_id: aliceSession, generation: acquired.claim_receipt.generation };
  await run({ op: 'claim_report', claim_proof, kind: 'error', text: 'before the upgrade', request_id: crypto.randomUUID() });
  return claim_proof;
}

/** Checks a store that upgraded from schema 12 after populateSchema12: every event keeps its seq, and a stopped report records claim_reported after them. */
export async function checkSchema12Upgrade(db: SqlExecutor, claim_proof: ClaimProof, before: Record<string, unknown>[]): Promise<void> {
  const run = (value: unknown) => executeOperation(db, parseOperation(value), 'alice');
  const sql = async (statement: string) => ((await db.batch([{ sql: statement, params: [] }]))[0]?.rows ?? []).map(row => ({ ...row }));
  assert.deepEqual(before.map(row => row.kind), ['created', 'claim_acquired'], 'schema 12 recorded no event for the report');
  assert.deepEqual(await sql('SELECT seq, issue_id, kind, fields_json, occurred_at, actor, relation FROM change_events ORDER BY seq'), before, 'the rebuild keeps every event with its seq');
  assert.deepEqual(await sql('SELECT version FROM schema_version'), [{ version: 17 }]);
  await run({ op: 'claim_report', claim_proof, kind: 'blocked', text: 'after the upgrade', request_id: crypto.randomUUID() });
  const page = await run({ op: 'changes', since: 0 });
  assert.ok('next_since' in page);
  assert.deepEqual(page.changes.map(({ seq, kind, report }) => ({ seq, kind, report })), [
    { seq: 1, kind: 'created', report: undefined }, { seq: 2, kind: 'claim_acquired', report: undefined },
    { seq: 3, kind: 'claim_reported', report: { kind: 'blocked', text: 'after the upgrade' } },
  ]);
}
