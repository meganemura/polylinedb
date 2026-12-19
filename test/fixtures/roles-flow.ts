// Runs the role flows on one store: create, edit, hold, report, replace, leave, history, replays, the derived board states,
// and the move a project rename makes. Local SQLite and workerd D1 run the same flows.
import assert from 'node:assert/strict';
import { executeOperation, parseOperation, quietAfterSeconds, roleLabel, teamStateOf, teamStates } from '../../src/records/index.ts';
import { PolylinedbError } from '../../src/records/store/errors.ts';
import type { Actor, Hold, Role, TeamRow, TeamSummary } from '../../src/records/index.ts';
import type { SqlExecutor } from '../../src/records/persistence/persistence.ts';

type Row = Record<string, unknown>;
type Refusal = { code: string; status: number; details: unknown };

const owner: Actor = { id: 'access:owner', kind: 'human' };
const lead: Actor = { id: 'service:lead', kind: 'agent' };
const researcher: Actor = { id: 'service:research', kind: 'agent' };
const integrator: Actor = { id: 'service:integrator', kind: 'agent' };

const project = 'roles';

function helpers(db: SqlExecutor) {
  const run = async (value: unknown, actor: Actor = owner): Promise<Row> => await executeOperation(db, parseOperation(value), actor) as Row;
  const sql = async (statement: string, ...params: (string | number | null)[]) => ((await db.batch([{ sql: statement, params }]))[0]?.rows ?? []).map(row => ({ ...row }));
  const refusal = async (pending: Promise<unknown>): Promise<Refusal> => {
    try { await pending; } catch (error) {
      assert.ok(error instanceof PolylinedbError, String(error));
      return { code: error.code, status: error.status, details: error.details };
    }
    return assert.fail('The write was accepted');
  };
  const put = async (slug: string, body: Row = {}, actor: Actor = owner): Promise<Role> => {
    const result = await run({ op: 'role_put', project, slug, title: `${slug} title`, charter: `${slug} charter`, request_id: crypto.randomUUID(), ...body }, actor);
    return result.role as unknown as Role;
  };
  const hold = async (slug: string, actor: Actor, body: Row = {}): Promise<Hold> => {
    const result = await run({ op: 'role_hold', project, slug, session_id: crypto.randomUUID(), request_id: crypto.randomUUID(), ...body }, actor);
    return result.hold as unknown as Hold;
  };
  const proof = (hold: Hold) => ({ project: hold.project, slug: hold.slug, hold_id: hold.hold_id, session_id: hold.session_id });
  const team = async (named = project): Promise<TeamSummary> => (await run({ op: 'role_list', project: named })).team as unknown as TeamSummary;
  const rowOf = (summary: TeamSummary, slug: string): TeamRow => summary.roles.find(row => row.slug === slug) ?? assert.fail(`no row for ${slug}`);
  return { run, sql, refusal, put, hold, proof, team, rowOf };
}

const issue = (body: string, labels: string[]) => ({ op: 'create', prefix: 'ro', request_id: crypto.randomUUID(), tool: 'test', project, body, labels });

export async function runRolesFlow(db: SqlExecutor): Promise<void> {
  const { run, sql, refusal, put, hold, proof, team, rowOf } = helpers(db);

  // A role is created once; the second create of the same slug is refused with the role that is there.
  const created = await put('lead', { charter: 'Keeps the plan and decides' });
  assert.deepEqual([created.project, created.slug, created.reports_to, created.version, created.created_by], [project, 'lead', null, 1, owner.id]);
  assert.equal(created.created_at, created.updated_at);
  const exists = await refusal(run({ op: 'role_put', project, slug: 'lead', title: 'Another lead', charter: 'Another charter', request_id: crypto.randomUUID() }));
  assert.equal(exists.code, 'role_exists');
  assert.equal((exists.details as { role: Role }).role.charter, 'Keeps the plan and decides');

  // A replay of the creating request returns the role it created, and a different payload under that request is refused.
  const replayId = crypto.randomUUID();
  const replayed = await put('research-1', { request_id: replayId, reports_to: 'lead' });
  const again = await put('research-1', { request_id: replayId, reports_to: 'lead' });
  assert.deepEqual(again, replayed);
  const conflict = await refusal(run({ op: 'role_put', project, slug: 'research-2', title: 'research-2 title', charter: 'other', request_id: replayId }));
  assert.equal(conflict.code, 'request_conflict');

  // A slug is checked by the parser and by the table, and a role never reports to itself.
  for (const slug of ['3bad', 'Bad', 'has_underscore', 'a'.repeat(33), '-lead']) {
    assert.equal((await refusal(run({ op: 'role_put', project, slug, title: 't', charter: 'c', request_id: crypto.randomUUID() }))).code, 'invalid_input', slug);
  }
  assert.equal((await refusal(run({ op: 'role_put', project, slug: 'loop', title: 't', charter: 'c', reports_to: 'loop', request_id: crypto.randomUUID() }))).code, 'invalid_input');
  // reports_to need not exist yet, so a team can be written top down or bottom up.
  await put('research-2', { reports_to: 'integrator' });
  await put('integrator', { reports_to: 'lead' });

  // An edit names the version it observed; a stale version is refused with the current role.
  const edited = await put('lead', { title: 'Lead', charter: 'Keeps the plan', expected: 1 }, lead);
  assert.deepEqual([edited.version, edited.title, edited.updated_by, edited.created_by], [2, 'Lead', lead.id, owner.id]);
  const stale = await refusal(run({ op: 'role_put', project, slug: 'lead', title: 'Lead', charter: 'Other', expected: 1, request_id: crypto.randomUUID() }));
  assert.deepEqual([stale.code, stale.status, (stale.details as { role: Role }).role.version], ['role_conflict', 409, 2]);
  assert.equal((await refusal(run({ op: 'role_put', project, slug: 'absent', title: 't', charter: 'c', expected: 1, request_id: crypto.randomUUID() }))).code, 'role_not_found');
  assert.equal((await refusal(run({ op: 'role_hold', project, slug: 'absent', session_id: crypto.randomUUID(), request_id: crypto.randomUUID() }))).code, 'role_not_found');

  // A hold opens for one session; the hold id is the request UUID, and the store sets the time.
  const leadHold = await hold('lead', lead, { agent_label: 'Codex' });
  assert.deepEqual([leadHold.project, leadHold.slug, leadHold.actor, leadHold.agent_label, leadHold.ended_at, leadHold.end_reason, leadHold.report],
    [project, 'lead', lead.id, 'Codex', null, null, null]);
  assert.match(leadHold.started_at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);

  // A second session cannot take the role without replace, and the refusal names the current holder.
  const held = await refusal(run({ op: 'role_hold', project, slug: 'lead', session_id: crypto.randomUUID(), request_id: crypto.randomUUID() }, researcher));
  assert.deepEqual([held.code, held.status], ['role_held', 409]);
  assert.equal((held.details as { holder: Hold }).holder.hold_id, leadHold.hold_id);
  // replace needs a reason.
  assert.equal((await refusal(run({ op: 'role_hold', project, slug: 'lead', session_id: crypto.randomUUID(), request_id: crypto.randomUUID(), replace: true }, researcher))).code, 'invalid_input');

  // A replay of the call that opened the hold returns that hold; the same UUID with other arguments is refused.
  const replayHold = crypto.randomUUID();
  const session = crypto.randomUUID();
  const opened = await hold('research-1', researcher, { request_id: replayHold, session_id: session });
  assert.deepEqual(await hold('research-1', researcher, { request_id: replayHold, session_id: session }), opened);
  assert.equal((await refusal(run({ op: 'role_hold', project, slug: 'research-1', session_id: crypto.randomUUID(), request_id: replayHold }, researcher))).code, 'role_request_conflict');

  // A report replaces the newest line of the open hold, and only that session may write it.
  const working = await run({ op: 'role_report', hold_proof: proof(opened), kind: 'working', text: 'reading the paper', request_id: crypto.randomUUID() }, researcher);
  const reported = working.hold as unknown as Hold;
  assert.deepEqual([reported.report?.kind, reported.report?.text, reported.report?.waiting_on, reported.report?.next_wake_at], ['working', 'reading the paper', null, null]);
  assert.ok((reported.report?.at ?? 0) > 0);
  const wake = Math.floor(Date.now() / 1000) + 600;
  const waiting = await run({ op: 'role_report', hold_proof: proof(opened), kind: 'waiting', text: 'needs the measurement', waiting_on: 'integrator', next_wake_at: wake, request_id: crypto.randomUUID() }, researcher);
  assert.deepEqual([(waiting.hold as unknown as Hold).report?.kind, (waiting.hold as unknown as Hold).report?.waiting_on, (waiting.hold as unknown as Hold).report?.next_wake_at],
    ['waiting', 'integrator', wake]);
  // A wake time in the past, or past the horizon, is refused before any write.
  for (const next_wake_at of [Math.floor(Date.now() / 1000) - 1, Math.floor(Date.now() / 1000) + 31 * 24 * 60 * 60]) {
    assert.equal((await refusal(run({ op: 'role_report', hold_proof: proof(opened), kind: 'working', text: 'later', next_wake_at, request_id: crypto.randomUUID() }, researcher))).code, 'invalid_input');
  }
  const wrongSession = await refusal(run({ op: 'role_report', hold_proof: { ...proof(opened), session_id: crypto.randomUUID() }, kind: 'working', text: 'not mine', request_id: crypto.randomUUID() }, researcher));
  assert.deepEqual([wrongSession.code, wrongSession.status], ['hold_conflict', 409]);
  assert.equal((wrongSession.details as { holder: Hold }).holder.hold_id, opened.hold_id);

  // Taking the role with a reason ends the hold that was open, in the same batch.
  const taken = await hold('lead', integrator, { replace: true, reason: 'the lead session stopped' });
  assert.notEqual(taken.hold_id, leadHold.hold_id);
  const endedRows = await sql('SELECT ended_at, end_reason FROM role_holds WHERE hold_id = ?', leadHold.hold_id);
  assert.equal(endedRows[0]?.end_reason, 'replaced: the lead session stopped');
  assert.ok(typeof endedRows[0]?.ended_at === 'string');
  assert.equal((await sql('SELECT COUNT(*) AS open FROM role_holds WHERE project = ? AND slug = ? AND ended_at IS NULL', project, 'lead'))[0]?.open, 1);

  // Leaving ends the hold, and a repeat of the same call returns the hold it ended.
  const leaveId = crypto.randomUUID();
  const left = (await run({ op: 'role_leave', hold_proof: proof(taken), reason: 'handed over', request_id: leaveId }, integrator)).hold as unknown as Hold;
  assert.deepEqual([left.hold_id, left.end_reason, left.report], [taken.hold_id, 'handed over', null]);
  assert.ok(typeof left.ended_at === 'string');
  assert.deepEqual((await run({ op: 'role_leave', hold_proof: proof(taken), reason: 'handed over', request_id: leaveId }, integrator)).hold, left);
  // An ended hold takes no report and no second end.
  assert.equal((await refusal(run({ op: 'role_report', hold_proof: proof(taken), kind: 'working', text: 'after the end', request_id: crypto.randomUUID() }, integrator))).code, 'hold_conflict');
  assert.equal((await refusal(run({ op: 'role_leave', hold_proof: proof(taken), reason: 'another reason', request_id: crypto.randomUUID() }, integrator))).code, 'hold_conflict');

  // The holder history is every turn at the role, newest first, and the role is unheld once the last hold ended.
  const shown = await run({ op: 'role_show', project, slug: 'lead' });
  assert.equal(shown.holder, null);
  const history = shown.history as unknown as Hold[];
  assert.deepEqual(history.map(entry => [entry.hold_id, entry.end_reason]),
    [[taken.hold_id, 'handed over'], [leadHold.hold_id, 'replaced: the lead session stopped']]);
  assert.equal(shown.next_cursor, null);
  assert.deepEqual((shown.role as unknown as Role).title, 'Lead');

  // A third turn at the role is the newest hold, and the open hold is the holder.
  const back = await hold('lead', lead);
  const reopened = await run({ op: 'role_show', project, slug: 'lead' });
  assert.equal((reopened.holder as unknown as Hold).hold_id, back.hold_id);
  assert.equal((reopened.history as unknown as Hold[])[0]?.hold_id, back.hold_id);

  // The label role:<slug> is what a role owns, and role_show names those issues with their claim runs.
  const first = await run(issue('Measure the純増', [roleLabel('research-1'), 'ready']));
  const second = await run(issue('Second experiment', [roleLabel('research-1'), 'ready']));
  const other = await run(issue('Nobody owns this', ['ready']));
  const firstId = String((first.issue as Row).id);
  const secondId = String((second.issue as Row).id);
  const unclaimed = await run({ op: 'role_show', project, slug: 'research-1' });
  assert.deepEqual((unclaimed.owned as Row[]).map(entry => [entry.id, entry.title, entry.status, entry.run]),
    [[firstId, 'Measure the純増', 'open', null], [secondId, 'Second experiment', 'open', null]]);
  assert.equal(unclaimed.owned_more, 0);
  assert.deepEqual((await run({ op: 'role_show', project, slug: 'lead' })).owned, []);
  assert.ok(!(unclaimed.owned as Row[]).some(entry => entry.id === String((other.issue as Row).id)));

  // A claim on an owned issue becomes the run the board counts, and its holder starts the work.
  const scope = await run({ op: 'claim_show', issue_id: secondId });
  const incarnation = ((scope.claim as Row).store_incarnation) as string;
  const claimSession = crypto.randomUUID();
  const receipt = (await run({ op: 'claim_acquire', issue_id: secondId, incarnation, session_id: claimSession, request_id: crypto.randomUUID(), agent_label: 'Codex' }, researcher)).claim_receipt as Row;
  const claim_proof = { issue_id: secondId, incarnation, session_id: claimSession, generation: receipt.generation };
  await run({ op: 'update', id: secondId, changes: [{ field: 'status', value: 'in_progress', expected: 1 }], claim_proof }, researcher);
  const claimed = await run({ op: 'role_show', project, slug: 'research-1' });
  assert.deepEqual((claimed.owned as Row[]).map(entry => [entry.id, entry.status, (entry.run as Row | null)?.state ?? null]),
    [[firstId, 'open', null], [secondId, 'in_progress', 'working']]);

  // The board: one row per role, worst state first, then slug; attention counts the states a person acts on.
  const board = await team();
  assert.equal(board.project, project);
  assert.deepEqual(board.roles.map(row => row.slug).sort(), ['integrator', 'lead', 'research-1', 'research-2']);
  assert.equal(board.more, false);
  const order = board.roles.map(row => teamStates.indexOf(row.state));
  assert.deepEqual(order, [...order].sort((left, right) => left - right), 'the board sorts worst first');
  assert.deepEqual([rowOf(board, 'integrator').state, rowOf(board, 'research-2').state], ['unheld', 'unheld']);
  assert.equal(rowOf(board, 'research-1').state, 'waiting');
  assert.equal(rowOf(board, 'research-1').holder?.report?.waiting_on, 'integrator');
  assert.deepEqual(rowOf(board, 'research-1').owned, { open: 1, in_progress: 1, claimed: 1 });
  assert.equal(rowOf(board, 'research-1').runs.working, 1);
  assert.deepEqual([rowOf(board, 'lead').state, rowOf(board, 'lead').reports_to, rowOf(board, 'lead').owned], ['working', null, { open: 0, in_progress: 0, claimed: 0 }]);
  assert.deepEqual(board.attention, { unheld: 2, stopped: 0, errored: 0, quiet: 0, waiting: 1 });
  assert.ok((rowOf(board, 'research-1').last_activity ?? 0) > 0);
  assert.equal(rowOf(board, 'integrator').last_activity, null);

  // A claim that reported an error makes the role errored, which outranks the holder's own waiting line.
  await run({ op: 'claim_report', claim_proof, kind: 'error', text: 'the build fell over', request_id: crypto.randomUUID() }, researcher);
  const errored = await team();
  assert.equal(rowOf(errored, 'research-1').state, 'errored');
  assert.equal(rowOf(errored, 'research-1').runs.errored, 1);
  assert.equal(errored.attention.errored, 1);

  // A holder that says it stopped outranks an errored run.
  await run({ op: 'role_report', hold_proof: proof(opened), kind: 'stopped', text: 'the session ended', request_id: crypto.randomUUID() }, researcher);
  assert.equal(rowOf(await team(), 'research-1').state, 'stopped');
  await run({ op: 'role_report', hold_proof: proof(opened), kind: 'idle', text: 'nothing to do', request_id: crypto.randomUUID() }, researcher);
  assert.equal(rowOf(await team(), 'research-1').state, 'errored');
  await run({ op: 'claim_release', claim_proof, expected_revision: 2, request_id: crypto.randomUUID() }, researcher);
  assert.equal(rowOf(await team(), 'research-1').state, 'idle');

  // The decision table itself, over every state: the first rule that holds names the state.
  const runs = (over: Partial<Record<string, number>> = {}) => ({ working: 0, waiting: 0, errored: 0, finishing: 0, quiet: 0, ...over });
  const report = (kind: string) => ({ kind, text: 'line', waiting_on: null, next_wake_at: null, at: 1 });
  assert.deepEqual([
    teamStateOf({ held: false, report: report('working'), runs: runs({ errored: 1 }), idleFor: 10_000 } as never),
    teamStateOf({ held: true, report: report('stopped'), runs: runs({ errored: 1 }), idleFor: 0 } as never),
    teamStateOf({ held: true, report: report('working'), runs: runs({ errored: 1 }), idleFor: 0 } as never),
    teamStateOf({ held: true, report: null, runs: runs(), idleFor: quietAfterSeconds } as never),
    teamStateOf({ held: true, report: null, runs: runs(), idleFor: quietAfterSeconds - 1 } as never),
    teamStateOf({ held: true, report: report('waiting'), runs: runs(), idleFor: 0 } as never),
    teamStateOf({ held: true, report: report('working'), runs: runs({ waiting: 1 }), idleFor: 0 } as never),
    teamStateOf({ held: true, report: report('idle'), runs: runs(), idleFor: 0 } as never),
    teamStateOf({ held: true, report: report('working'), runs: runs(), idleFor: 0 } as never),
    teamStateOf({ held: true, report: report('working'), runs: runs(), idleFor: quietAfterSeconds } as never),
    teamStateOf({ held: true, report: report('waiting'), runs: runs(), idleFor: quietAfterSeconds } as never),
    teamStateOf({ held: true, report: { ...report('waiting'), next_wake_at: 1000 }, runs: runs(), idleFor: 0, observedAt: 1000 + quietAfterSeconds } as never),
    teamStateOf({ held: true, report: { ...report('idle'), next_wake_at: 1000 }, runs: runs(), idleFor: 0, observedAt: 1000 + quietAfterSeconds - 1 } as never),
  ], ['unheld', 'stopped', 'errored', 'quiet', 'working', 'waiting', 'waiting', 'idle', 'working', 'quiet', 'waiting', 'quiet', 'idle']);

  // A holder that has said nothing and whose issues have not moved for the claim quiet window is quiet on the board.
  // The store sets every hold time, and no update may move one, so an old hold is written as a row.
  const old = crypto.randomUUID();
  const oldSession = crypto.randomUUID();
  await sql('INSERT INTO role_holds(hold_id,project,slug,actor,agent_label,session_id,started_at,payload) VALUES (?,?,?,?,?,?,?,?)',
    old, project, 'research-2', researcher.id, 'codex-2', oldSession, '2020-01-01T00:00:00.000Z', '{"op":"role_hold"}');
  assert.equal(rowOf(await team(), 'research-2').state, 'quiet');
  assert.equal((await team()).attention.quiet, 1);
  await run({ op: 'role_report', hold_proof: { project, slug: 'research-2', hold_id: old, session_id: oldSession }, kind: 'working', text: 'back on the second experiment', request_id: crypto.randomUUID() }, researcher);
  assert.equal(rowOf(await team(), 'research-2').state, 'working');
  await run({ op: 'role_leave', hold_proof: { project, slug: 'research-2', hold_id: old, session_id: oldSession }, reason: 'the quiet case is done', request_id: crypto.randomUUID() }, researcher);
  assert.equal(rowOf(await team(), 'research-2').state, 'unheld');

  // A rename moves every role and every hold to the new project, and the old name still reaches the board.
  const renamed = await run({ op: 'project_rename', from: project, to: 'owner/roles' });
  assert.equal((renamed.renamed as Row).from, project);
  const moved = await team('owner/roles');
  assert.deepEqual(moved.roles.map(row => row.slug).sort(), ['integrator', 'lead', 'research-1', 'research-2']);
  assert.equal(rowOf(moved, 'research-1').holder?.project, 'owner/roles');
  assert.deepEqual((await sql('SELECT COUNT(*) AS left_behind FROM roles WHERE project = ?', project))[0]?.left_behind, 0);
  assert.deepEqual((await sql('SELECT COUNT(*) AS left_behind FROM role_holds WHERE project = ?', project))[0]?.left_behind, 0);
  assert.equal((await sql('SELECT COUNT(*) AS kept FROM role_holds WHERE project = ?', 'owner/roles'))[0]?.kept, 5);
  const followed = await run({ op: 'role_list', project });
  assert.deepEqual(followed.project_moved, { from: project, to: 'owner/roles' });
  assert.equal((followed.team as unknown as TeamSummary).project, 'owner/roles');
  // The receipt of a creation keeps the project it was created in, so a later rename does not break a replay.
  assert.equal((await sql('SELECT COUNT(*) AS receipts FROM role_requests WHERE project = ?', project))[0]?.receipts, 4);

  // The identity of a role and of a hold never changes, and an ended hold takes no update at all.
  for (const statement of [
    ['UPDATE roles SET project = ? WHERE slug = ?', 'owner/other', 'lead'],
    ['UPDATE roles SET slug = ? WHERE slug = ?', 'other', 'lead'],
    ['UPDATE role_holds SET actor = ? WHERE hold_id = ?', 'service:other', back.hold_id],
    ['UPDATE role_holds SET session_id = ? WHERE hold_id = ?', crypto.randomUUID(), back.hold_id],
    ['UPDATE role_holds SET report_text = ? WHERE hold_id = ?', 'rewritten', taken.hold_id],
  ] as [string, string, string][]) {
    await assert.rejects(sql(...statement), /role_identity_immutable|role_hold_immutable|role_hold_ended/, statement[0]);
  }
  // A role of another project cannot own a hold, and a role is never its own superior.
  await assert.rejects(sql('INSERT INTO role_holds(hold_id,project,slug,actor,agent_label,session_id,started_at,payload) VALUES (?,?,?,?,?,?,?,?)',
    crypto.randomUUID(), 'owner/absent', 'lead', 'service:x', null, crypto.randomUUID(), '2026-01-01T00:00:00.000Z', '{}'), /FOREIGN KEY|foreign key/);
  await assert.rejects(sql('UPDATE roles SET reports_to = slug WHERE slug = ?', 'lead'), /CHECK|constraint/);
}

/** The board of an invented team, for a reader that renders it: one role per state the board sorts by. */
export async function writeTeamFixture(db: SqlExecutor, named = 'kettle'): Promise<void> {
  const run = async (value: unknown, actor: Actor = owner) => await executeOperation(db, parseOperation(value), actor) as Row;
  const put = (slug: string, title: string, charter: string, reports_to?: string) =>
    run({ op: 'role_put', project: named, slug, title, charter, request_id: crypto.randomUUID(), ...(reports_to === undefined ? {} : { reports_to }) });
  await put('lead', 'Lead', 'Keeps the plan, decides, and reports to nobody');
  await put('research-1', 'Researcher 1', 'Runs the first experiment', 'lead');
  await put('research-2', 'Researcher 2', 'Runs the second experiment', 'lead');
  await put('integrator', 'Integrator', 'Measures every submission', 'lead');
  const hold = async (slug: string, actor: Actor, label: string) => {
    const session_id = crypto.randomUUID();
    const result = await run({ op: 'role_hold', project: named, slug, session_id, agent_label: label, request_id: crypto.randomUUID() }, actor);
    return result.hold as unknown as Hold;
  };
  const proof = (hold: Hold) => ({ project: hold.project, slug: hold.slug, hold_id: hold.hold_id, session_id: hold.session_id });
  const leadHold = await hold('lead', lead, 'claude-lead');
  await run({ op: 'role_report', hold_proof: proof(leadHold), kind: 'working', text: 'reading the board', request_id: crypto.randomUUID() }, lead);
  // A hold whose time the store set is always recent, so the quiet row is written with an old start.
  await db.batch([{ sql: 'INSERT INTO role_holds(hold_id,project,slug,actor,agent_label,session_id,started_at,payload) VALUES (?,?,?,?,?,?,?,?)',
    params: [crypto.randomUUID(), named, 'research-1', researcher.id, 'codex-1', crypto.randomUUID(), '2026-01-01T00:00:00.000Z', '{"op":"role_hold"}'] }]);
  const held = await hold('integrator', integrator, 'claude-integrator');
  await run({ op: 'role_report', hold_proof: proof(held), kind: 'waiting', text: 'waiting for the second patch', waiting_on: 'research-2', request_id: crypto.randomUUID() }, integrator);
  // research-2 stays unheld, and one issue carries its label so the board shows a count with no holder.
  await run({ op: 'create', prefix: 'ke', request_id: crypto.randomUUID(), tool: 'test', project: named, body: 'Second experiment', labels: [roleLabel('research-2')] });
}
