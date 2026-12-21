// Interleaves competing changes with each team write, loses responses after a commit, and checks the close and paging rules.
// SQLite and D1 callers supply the executor, so both stores answer the same cases.
import assert from 'node:assert/strict';
import { executeOperation, parseOperation } from '../../src/records/index.ts';
import type { Actor } from '../../src/transition/index.ts';
import type { SqlExecutor } from '../../src/records/persistence/persistence.ts';

const project = 'race/team';
const owner: Actor = { id: 'local:operator', kind: 'human' };
const builder = { actor: { id: 'local:builder', kind: 'agent' } as Actor, session: '00000000-0000-4000-8000-0000000000a1', role: 'builder' };
const reviewer = { actor: { id: 'local:reviewer', kind: 'agent' } as Actor, session: '00000000-0000-4000-8000-0000000000a2', role: 'reviewer' };
const rival = { actor: { id: 'local:rival', kind: 'agent' } as Actor, session: '00000000-0000-4000-8000-0000000000a3', role: 'reviewer' };
type Member = typeof builder;

const isTeamWrite = (sql: string) => /INSERT INTO change_writer/.test(sql);

/** Runs `interfere` once, right before the first write batch, after the operation has read everything it decides on. */
function racing(db: SqlExecutor, interfere: () => Promise<unknown>): SqlExecutor {
  let pending: typeof interfere | undefined = interfere;
  return { reads: db.reads, async batch(statements) {
    if (pending && statements.some(({ sql }) => isTeamWrite(sql))) { const step = pending; pending = undefined; await step(); }
    return db.batch(statements);
  } };
}

/** Commits the first write batch and then fails, as a dropped connection does. */
function losingResponse(db: SqlExecutor): SqlExecutor {
  let lost = false;
  return { reads: db.reads, async batch(statements) {
    const answer = await db.batch(statements);
    if (!lost && statements.some(({ sql }) => isTeamWrite(sql))) { lost = true; throw new Error('response lost after commit'); }
    return answer;
  } };
}

export async function runTeamRaces(db: SqlExecutor, prefix: string): Promise<string[]> {
  const covered: string[] = [];
  const run = async (value: Record<string, unknown>, actor: Actor = owner, target: SqlExecutor = db): Promise<any> =>
    executeOperation(target, parseOperation({ request_id: crypto.randomUUID(), ...value }), actor);
  const plain = async (value: Record<string, unknown>, actor: Actor = owner): Promise<any> => executeOperation(db, parseOperation(value), actor);
  const rows = async (sql: string, ...params: (string | number)[]) => (await db.batch([{ sql, params }]))[0]?.rows ?? [];
  const create = async (extra: Record<string, unknown> = {}): Promise<string> =>
    (await run({ op: 'create', prefix, tool: 'race', project, body: 'Work', labels: ['ready'], ...extra })).issue.id;
  const as = (member: Member, value: Record<string, unknown>, target: SqlExecutor = db) =>
    run({ project, session_id: member.session, ...value }, member.actor, target);
  const start = (member: Member, target: string, through?: SqlExecutor) => as(member, { op: 'team_start', target, role: member.role }, through);
  const offer = async (id: string) => (await as(builder, { op: 'team_handoff', work_id: id, to_role: 'reviewer', from_role: 'builder', next_step: 'Review' })).request.id as string;
  const holder = async (id: string) => (await rows('SELECT actor, released_at FROM issue_claims WHERE issue_id = ?', id)).map(row => row.released_at === null ? row.actor : null)[0] ?? null;
  const expire = (id: string) => rows('UPDATE issue_claims SET acquired_at = acquired_at - 1000, changed_at = changed_at - 1000, expires_at = acquired_at - 999 WHERE issue_id = ?', id);
  /** Everything a refused write could have left behind on one issue. */
  const trace = async (id: string) => JSON.stringify([
    await rows('SELECT status, status_v, labels_json, labels_v FROM issues WHERE id = ?', id),
    await rows('SELECT * FROM issue_claims WHERE issue_id = ?', id),
    await rows('SELECT COUNT(*) AS n FROM claim_requests WHERE issue_id = ?', id),
    await rows('SELECT COUNT(*) AS n FROM comments WHERE issue_id = ?', id),
    await rows('SELECT * FROM team_work_state WHERE issue_id = ?', id),
    await rows('SELECT * FROM team_requests WHERE work_id = ? ORDER BY id', id),
    await rows('SELECT COUNT(*) AS n FROM team_notifications WHERE work_id = ?', id),
  ]);
  /** The operation is refused with `code`, and the only trace is what the interference itself wrote. */
  const refused = async (name: string, id: string, interfere: () => Promise<unknown>, attempt: (through: SqlExecutor) => Promise<unknown>, code: string) => {
    let after = '';
    await assert.rejects(attempt(racing(db, async () => { await interfere(); after = await trace(id); })), { code }, name);
    assert.notEqual(after, '', `${name}: the interference ran`);
    assert.equal(await trace(id), after, `${name}: the refused write left nothing`);
    covered.push(name);
  };

  for (const slug of ['builder', 'reviewer']) await run({ op: 'role_put', project, slug, title: slug, charter: slug });

  // A replacement finds what it needs under its role: work handed back, a question its predecessor accepted, and nothing it cannot do.
  const labelsOf = async (work: string) => JSON.parse(String((await rows('SELECT labels_json FROM issues WHERE id = ?', work))[0]!.labels_json));
  const nextFor = async (role: string) => (await plain({ op: 'team_context', project, role }, { id: `local:new-${role}`, kind: 'agent' })).team_context.next as { id: string; reason: string }[];
  let id = await create({ priority: 0 }); await start(builder, id);
  assert.ok(!(await nextFor('reviewer')).some(row => row.id === id), 'the work of another role is not the next step');
  const givenBack = await offer(id); await start(reviewer, givenBack);
  assert.deepEqual(await labelsOf(id), ['ready', 'role:reviewer']);
  await expire(id);
  await as(reviewer, { op: 'team_done', target: givenBack, role: 'reviewer', outcome: 'return', reason: 'gap' });
  assert.deepEqual([await labelsOf(id), (await rows('SELECT status FROM issues WHERE id = ?', id))[0]!.status], [['ready', 'role:builder'], 'open'], 'a return after the lease ended gives the work back too');
  assert.equal((await nextFor('builder')).find(row => row.reason === 'Ready to start')!.id, id, 'the returned work is the first to start for its role');
  await start(builder, id);
  const taken = await offer(id); await start(reviewer, taken); await expire(id); await start(rival, id);
  const held2 = await trace(id);
  await as(reviewer, { op: 'team_done', target: taken, role: 'reviewer', outcome: 'return', reason: 'late' });
  assert.equal(await holder(id), rival.actor.id, 'a late return leaves the work of a third session');
  assert.notEqual(await trace(id), held2);
  const unlabeled = await create({ labels: [], priority: 0 });
  assert.ok(!(await nextFor('builder')).some(row => row.id === unlabeled), 'an agent is not offered work it may not start');
  const orphan = (await as(rival, { op: 'team_ask', to_role: 'reviewer', work_id: id, body: 'Orphan?' })).request.id;
  await start(reviewer, orphan);
  assert.ok((await nextFor('reviewer')).some(row => row.id === orphan), 'an accepted question stays on the list of its role');
  const replacement = { actor: { id: 'local:new-reviewer', kind: 'agent' as const }, session: crypto.randomUUID(), role: 'reviewer' };
  await assert.rejects(as(replacement, { op: 'team_done', target: orphan, role: 'builder', result: 'No' }), { code: 'request_already_accepted' });
  assert.equal((await as(replacement, { op: 'team_done', target: orphan, role: 'reviewer', result: 'Yes' })).request.state, 'answered');
  covered.push('replacement');

  id = await create(); await start(builder, id);
  assert.equal((await rows('SELECT expires_at - changed_at AS ttl FROM issue_claims WHERE issue_id = ?', id))[0]!.ttl, 1800, 'ordinary work fits in one lease');

  // Taking work.
  id = await create();
  await start(builder, id); await as(builder, { op: 'team_handoff', work_id: id, to_role: 'reviewer', next_step: 'x' });
  await expire(id);
  await refused('start of work whose expired lease a rival took', id, () => start(rival, id), through => start(reviewer, id, through), 'claim_conflict');
  assert.equal(await holder(id), rival.actor.id);
  id = await create();
  await refused('start of new work a rival took', id, () => start(rival, id), through => start(reviewer, id, through), 'claim_conflict');
  id = await create();
  await refused('start after the ready label was removed', id,
    () => plain({ op: 'update', id, changes: [{ field: 'labels', value: [], expected: 1 }] }), through => start(builder, id, through), 'not_ready');
  const blocker = await create();
  id = await create();
  await refused('start after a prerequisite was added', id,
    () => run({ op: 'dependency_add', dependent_id: id, blocker_id: blocker, expected_revision: 1 }), through => start(builder, id, through), 'dependency_blocked');
  id = await create();
  await plain({ op: 'close', id, expected: 1 });
  await assert.rejects(start(builder, id), { code: 'conflict' }, 'closed work does not start');

  // Accepting a handoff.
  id = await create(); await start(builder, id);
  let offered = await offer(id);
  await refused('acceptance after the sender cancelled', id,
    () => as(builder, { op: 'team_done', target: offered, role: 'builder', outcome: 'cancel' }), through => start(reviewer, offered, through), 'request_closed');
  assert.equal(await holder(id), builder.actor.id);
  offered = await offer(id);
  await refused('acceptance after a rival accepted', id, () => start(rival, offered), through => start(reviewer, offered, through), 'request_already_accepted');
  assert.equal(await holder(id), rival.actor.id);
  id = await create(); await start(builder, id);
  offered = await offer(id);
  await expire(id); await start(rival, id);
  await assert.rejects(start(reviewer, offered), { code: 'handoff_stale' }, 'an old offer does not take a lease the sender no longer holds');
  assert.equal(await holder(id), rival.actor.id);
  id = await create(); await start(builder, id);
  offered = await offer(id);
  await expire(id);
  await start(reviewer, offered);
  assert.equal(await holder(id), reviewer.actor.id, 'a sender that stopped does not hold the handoff back');

  // The same races where nothing but the lease, the labels, or the clock moved.
  id = await create(); await start(builder, id); await expire(id);
  await refused('start of expired work a rival took without a role', id, () => as(rival, { op: 'team_start', target: id }), through => as(reviewer, { op: 'team_start', target: id }, through), 'claim_conflict');
  id = await create(); await start(builder, id);
  const outrun = await offer(id);
  await refused('acceptance after a third session took the expired lease', id, async () => { await expire(id); await as(rival, { op: 'team_start', target: id }); },
    through => start(reviewer, outrun, through), 'handoff_stale');
  id = await create(); await start(builder, id);
  const relabelled = await offer(id);
  const labels = (await plain({ op: 'show', id })).issue;
  await start(reviewer, relabelled, racing(db, () => plain({ op: 'update', id, changes: [{ field: 'labels', value: [...labels.labels, 'urgent'], expected: labels.versions.labels }] })));
  assert.ok((await plain({ op: 'show', id })).issue.labels.includes('urgent'), 'acceptance keeps a label added in between');
  id = await create();
  const contested = (await as(builder, { op: 'team_ask', to_role: 'reviewer', work_id: id, body: 'q' })).request.id;
  await refused('acceptance of a question a rival accepted', id, () => start(rival, contested), through => start(reviewer, contested, through), 'request_already_accepted');
  const late = (await as(builder, { op: 'team_ask', to_role: 'reviewer', work_id: id, body: 'q', expires_in: 60 })).request.id;
  await refused('answer after the deadline passed', id, () => rows('UPDATE team_requests SET expires_at = 1 WHERE id = ?', late),
    through => as(reviewer, { op: 'team_done', target: late, role: 'reviewer', result: 'x' }, through), 'request_expired');
  id = await create();
  await refused('completion of unclaimed work that was closed', id, () => plain({ op: 'close', id, expected: 1 }),
    through => run({ op: 'team_done', project, target: id, session_id: crypto.randomUUID(), result: 'x' }, owner, through), 'conflict');
  id = await create(); await start(builder, id);
  const [identity] = await rows('SELECT incarnation FROM memory_store_identity');
  await refused('update after the store was replaced', id, () => rows('UPDATE memory_store_identity SET incarnation = ?', 'f'.repeat(32)),
    through => as(builder, { op: 'team_update', work_id: id, note: 'late' }, through), 'claim_required');
  await rows('UPDATE memory_store_identity SET incarnation = ?', String(identity!.incarnation));

  // Writing after ownership moved.
  for (const [name, write] of [
    ['update', { op: 'team_update', note: 'late' }], ['handoff', { op: 'team_handoff', to_role: 'reviewer', next_step: 'late' }],
    ['completion', { op: 'team_done', result: 'late' }],
  ] as const) {
    id = await create(); await start(builder, id);
    const moved = await offer(id);
    const target = write.op === 'team_done' ? { target: id } : { work_id: id };
    await refused(`${name} after the recipient accepted`, id, () => start(reviewer, moved), through => as(builder, { ...write, ...target }, through), 'claim_required');
    id = await create(); await start(builder, id);
    const again = write.op === 'team_done' ? { target: id } : { work_id: id };
    await refused(`${name} after the lease expired`, id, () => expire(id), through => as(builder, { ...write, ...again }, through), 'claim_required');
  }

  // Answering.
  id = await create();
  const asked = (await as(builder, { op: 'team_ask', to_role: 'reviewer', work_id: id, body: 'Which?' })).request.id;
  await refused('answer after a rival answered', id, () => as(rival, { op: 'team_done', target: asked, role: 'reviewer', result: 'First' }),
    through => as(reviewer, { op: 'team_done', target: asked, role: 'reviewer', result: 'Second' }, through), 'request_closed');
  await assert.rejects(as(builder, { op: 'team_ask', to_role: 'reviewr', work_id: id, body: 'Typo' }), { code: 'not_found' }, 'a role that does not exist gets no request');

  // Closing follows the rules of close.
  id = await create(); await start(builder, id);
  await run({ op: 'item_add', id, kind: 'check', text: 'Suite is green' });
  await assert.rejects(as(builder, { op: 'team_done', target: id, result: 'x' }), { code: 'items_open' });
  id = await create(); await start(builder, id);
  await refused('completion after a check was added', id, () => run({ op: 'item_add', id, kind: 'check', text: 'Suite is green' }),
    through => as(builder, { op: 'team_done', target: id, result: 'x' }, through), 'items_open');
  id = await create(); await start(builder, id);
  await run({ op: 'resource_add', issue_id: id, kind: 'd1', name: 'scratch', expected_revision: 1 });
  await assert.rejects(as(builder, { op: 'team_done', target: id, result: 'x' }), { code: 'resources_remaining' });

  // A response lost after the commit: the same request returns the first result and writes nothing more.
  id = await create();
  const replays = async (name: string, member: Member, value: Record<string, unknown>) => {
    const request = { ...value, request_id: crypto.randomUUID() };
    await assert.rejects(as(member, request, losingResponse(db)), /response lost/, name);
    const written = await trace(id);
    const replayed = await as(member, request);
    assert.deepEqual(await as(member, request), replayed, name);
    assert.equal(await trace(id), written, `${name}: the replay wrote nothing`);
    assert.equal(replayed.notifications.role, value.role ?? value.from_role ?? null, `${name}: the replay reads the caller's notifications`);
    covered.push(`lost response of ${name}`);
    return replayed;
  };
  await replays('start', builder, { op: 'team_start', target: id, role: 'builder' });
  await replays('update', builder, { op: 'team_update', work_id: id, note: 'n', knowledge: { kind: 'decision', summary: 'd' } });
  const question = await replays('ask', builder, { op: 'team_ask', to_role: 'reviewer', work_id: id, body: 'q' });
  await replays('question acceptance', reviewer, { op: 'team_start', target: question.request.id, role: 'reviewer' });
  await replays('answer', reviewer, { op: 'team_done', target: question.request.id, role: 'reviewer', result: 'a' });
  const transfer = await replays('handoff', builder, { op: 'team_handoff', work_id: id, to_role: 'reviewer', from_role: 'builder', next_step: 'n' });
  await replays('handoff acceptance', reviewer, { op: 'team_start', target: transfer.request.id, role: 'reviewer' });
  await replays('completion', reviewer, { op: 'team_done', target: id, role: 'reviewer', result: 'r' });

  // Many sessions at once: one takes the work, and every request gets an ID of its own.
  id = await create();
  const crowd = await Promise.allSettled(Array.from({ length: 8 }, (_, index) =>
    run({ op: 'team_start', project, target: id, session_id: crypto.randomUUID() }, { id: `local:crowd-${index}`, kind: 'agent' })));
  assert.equal(crowd.filter(({ status }) => status === 'fulfilled').length, 1);
  for (const lost of crowd) if (lost.status === 'rejected') assert.equal(lost.reason.code, 'claim_conflict');
  const questions = await Promise.all(Array.from({ length: 8 }, (_, index) => as(builder, { op: 'team_ask', to_role: 'reviewer', work_id: id, body: `q${index}` })));
  assert.equal(new Set(questions.map(({ request }) => request.id)).size, 8);
  covered.push('eight sessions at once');

  // Holding a role through start leaves a turn the roles domain can read.
  const held = await as(builder, { op: 'team_start', target: 'builder' });
  const shown = await plain({ op: 'role_show', project, slug: 'builder' });
  assert.equal(shown.holder.hold_id, held.role_hold.hold_id);
  await assert.rejects(as(rival, { op: 'team_start', target: 'builder' }), { code: 'role_held' });

  // Retraction reaches the other roles on that work, not only the one that retracted.
  id = await create(); await start(builder, id);
  const wrong = (await as(builder, { op: 'team_update', work_id: id, role: 'builder', knowledge: { kind: 'decision', summary: 'Wrong' } })).knowledge.id;
  await as(builder, { op: 'team_ask', to_role: 'reviewer', from_role: 'builder', work_id: id, body: 'ok?' });
  await as(builder, { op: 'team_update', work_id: id, role: 'builder', retract_knowledge_id: wrong, retract_reason: 'Counterexample' });
  assert.deepEqual((await rows("SELECT recipient_role FROM team_notifications WHERE kind = 'knowledge_retracted' AND ref_id = ?", wrong)).map(row => row.recipient_role), ['reviewer']);

  // A blocker reaches the role that can clear it and the roles waiting on the work, once per text.
  const blockedNotices = async () => (await rows("SELECT recipient_role FROM team_notifications WHERE kind = 'work_blocked' AND work_id = ? ORDER BY seq", id)).map(row => row.recipient_role);
  id = await create(); await start(builder, id);
  await as(builder, { op: 'team_update', work_id: id, role: 'builder', blocker: 'No credentials' });
  assert.deepEqual(await blockedNotices(), ['owner'], 'a role that reports to nobody tells the owner');
  await as(builder, { op: 'team_update', work_id: id, role: 'builder', blocker: 'No credentials', note: 'Still waiting' });
  assert.deepEqual(await blockedNotices(), ['owner'], 'the same blocker is told once');
  await run({ op: 'role_put', project, slug: 'lead', title: 'lead', charter: 'lead' });
  await run({ op: 'role_put', project, slug: 'reviewer', title: 'reviewer', charter: 'reviewer', reports_to: 'lead', expected: 1 });
  await start(reviewer, await offer(id));
  await as(reviewer, { op: 'team_update', work_id: id, role: 'reviewer', blocker: 'Flaky suite' });
  assert.deepEqual(await blockedNotices(), ['owner', 'builder', 'lead'], 'the sender of an accepted handoff waits on the work too');

  // Acknowledging in two places moves the cursor to the newer one, and a cursor from another store does not hide what comes later.
  const reads = { project, role: 'builder' };
  const unread = async () => (await plain({ op: 'team_context', ...reads })).team_context.notifications;
  const newest = (await unread()).latest_seq;
  await Promise.all([newest, 1].map(ack_seq => as(builder, { op: 'team_ask', to_role: 'reviewer', from_role: 'builder', work_id: id, body: 'ack', ack_seq })));
  assert.equal((await unread()).acked_seq, newest);
  await assert.rejects(as(builder, { op: 'team_ask', to_role: 'reviewer', from_role: 'builder', work_id: id, body: 'ack', ack_seq: newest + 1000 }), { code: 'invalid_input' });
  await assert.rejects(plain({ op: 'team_context', ...reads, since_seq: newest + 1000 }), { code: 'invalid_input' });
  assert.equal((await unread()).acked_seq, newest);

  // Evidence that only the writer can open, and a source that names no record here, are marked for the writer and for the reader.
  const cited = await create(); await start(builder, cited);
  const local = await as(builder, { op: 'team_handoff', work_id: cited, to_role: 'reviewer', from_role: 'builder', next_step: 'Check', evidence: 'log in /Users/me/run.log' });
  assert.deepEqual([local.request.unreadable, local.work_state.unreadable], ['local_path', 'local_path']);
  const inbox = (await plain({ op: 'team_context', project, role: 'reviewer' }, reviewer.actor)).team_context;
  assert.equal(inbox.requests.incoming.find((request: { id: string }) => request.id === local.request.id).unreadable, 'local_path');
  const elsewhere = (await run({ op: 'create', prefix, tool: 'race', project: 'race/other', body: 'Elsewhere' })).issue.id;
  for (const [source_ref, mark] of [[cited, undefined], [`${prefix}-99999`, 'missing_record'], [`${prefix}-m99999`, 'missing_record'], [elsewhere, 'missing_record'],
    ['adr-12', undefined], ['https://ci.example/run/1', undefined], ['~/notes.md', 'local_path'], ['docs/home/setup.md', undefined]] as const) {
    const noted = await as(builder, { op: 'team_update', work_id: cited, knowledge: { kind: 'evidence', summary: 'Source', source_ref } });
    assert.equal(noted.knowledge.unreadable, mark, source_ref);
  }
  assert.equal((await as(builder, { op: 'team_update', work_id: cited, evidence: 'https://ci.example/run/1, also /tmp/run.log' })).work_state.unreadable, undefined);
  await as(builder, { op: 'team_done', target: cited, result: 'x' });
  await as(reviewer, { op: 'team_done', target: id, role: 'reviewer', result: 'x' });

  // Pages cover every open issue once, a small budget holds, and urgent requests stay in it.
  for (let index = 0; index < 55; index += 1) await create({ body: `Filler ${index} ${'x'.repeat(100)}` });
  await as(builder, { op: 'team_ask', to_role: 'reviewer', from_role: 'builder', work_id: id, body: 'long '.repeat(3000) });
  const open = (await rows("SELECT id FROM issues WHERE project = ? AND type <> 'epic' AND status <> 'closed'", project)).map(row => String(row.id)).sort();
  for (const max_bytes of [2048, 8192, 65536]) {
    const seen: string[] = [];
    let after: string | null = null;
    do {
      const context: any = (await plain({ op: 'team_context', project, role: 'reviewer', max_bytes, ...(after === null ? {} : { after }) }, reviewer.actor)).team_context;
      assert.ok(new TextEncoder().encode(JSON.stringify({ team_context: context })).byteLength <= max_bytes, `${max_bytes} bytes hold`);
      assert.ok(context.requests.incoming.length > 0, 'an incoming request stays');
      assert.equal(context.omitted.work, open.length - seen.length - context.work.length, 'omitted counts what is left');
      seen.push(...context.work.map((work: { id: string }) => work.id));
      after = context.cursor.next_after;
    } while (after !== null);
    assert.deepEqual(seen.toSorted(), open, `every open issue appears once at ${max_bytes} bytes`);
  }
  await assert.rejects(plain({ op: 'team_context', project, after: `${prefix}-99999` }), { code: 'not_found' });
  covered.push('paged context');
  return covered;
}
