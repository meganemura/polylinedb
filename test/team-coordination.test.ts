import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { initializeStore, openStore, upgradeStore } from '../src/local-store/index.ts';
import { executeOperation, parseOperation } from '../src/records/index.ts';
import { SCHEMA_V16_SQL, canonicalSnapshot } from '../src/records/persistence/persistence.ts';

const execFileAsync = promisify(execFile);
const cliPath = join(process.cwd(), 'src/cli.ts');

function makeSandbox() {
  const dataDir = mkdtempSync(join(tmpdir(), 'pd-team-data-'));
  const workDirA = mkdtempSync(join(tmpdir(), 'pd-team-work-a-'));
  const workDirB = mkdtempSync(join(tmpdir(), 'pd-team-work-b-'));
  chmodSync(dataDir, 0o700);
  const cleanup = () => {
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(workDirA, { recursive: true, force: true });
    rmSync(workDirB, { recursive: true, force: true });
  };
  return { dataDir, workDirA, workDirB, cleanup };
}

function runCli(dataDir: string, cwd: string, actor: string, args: string[], extraEnv: Record<string, string> = {}) {
  const out = execFileSync(process.execPath, [cliPath, '--data-dir', dataDir, '--actor', actor, ...args], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, NO_COLOR: '1', ...extraEnv },
  });
  return { json: JSON.parse(out), bytes: Buffer.byteLength(out, 'utf8') };
}

function runCliRaw(dataDir: string, cwd: string, actor: string, args: string[], extraEnv: Record<string, string> = {}) {
  return execFileAsync(process.execPath, [cliPath, '--data-dir', dataDir, '--actor', actor, ...args], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, NO_COLOR: '1', ...extraEnv },
  });
}

describe('local team coordination (6-verb E2E, safety, and migration)', () => {
  it('gives each checkout its own session, one session to a checkout and its subfolders, and takes POLYLINEDB_SESSION_ID over both', () => {
    const { dataDir, workDirA, workDirB, cleanup } = makeSandbox();
    try {
      execFileSync(process.execPath, [cliPath, '--data-dir', dataDir, 'init'], { cwd: workDirA });
      for (const directory of [workDirA, workDirB]) mkdirSync(join(directory, '.git'));
      mkdirSync(join(workDirA, 'src'));
      const target = runCli(dataDir, workDirA, 'local:agent', ['create', '--tool', 'demo', '--project', 'demo', '--label', 'ready', '--body', 'Work']).json.issue.id;
      const note = (directory: string, env: Record<string, string> = {}) => runCli(dataDir, directory, 'local:agent', ['update', target, '--project', 'demo', '--note', 'Progress'], env);
      runCli(dataDir, workDirA, 'local:agent', ['start', target, '--project', 'demo']);
      note(workDirA);
      note(join(workDirA, 'src'));
      assert.throws(() => note(workDirB), /claim_required/, 'the same actor in another checkout does not hold the lease');
      assert.throws(() => note(workDirA, { POLYLINEDB_SESSION_ID: randomUUID() }), /claim_required/, 'a named session is its own');
    } finally {
      cleanup();
    }
  });

  it('numbers a request and knowledge like their work, not like the repository, unless --prefix names another', () => {
    const { dataDir, workDirA, cleanup } = makeSandbox();
    try {
      execFileSync('git', ['init', '--quiet', workDirA]);
      runCli(dataDir, workDirA, 'local:agent', ['init', '--stealth', '--tool', 'demo', '--project', 'home', '--prefix', 'home']);
      const pd = (...args: string[]) => runCli(dataDir, workDirA, 'local:agent', [...args, '--project', 'away']).json;
      for (const slug of ['builder', 'reviewer']) pd('role', 'put', slug, '--title', slug, '--charter', slug);
      const work = pd('create', '--prefix', 'aw', '--label', 'ready', '--body', 'Work elsewhere').issue.id;
      assert.equal(work, 'aw-1');
      pd('start', work, '--role', 'builder');
      assert.equal(pd('ask', 'reviewer', '--role', 'builder', '--work', work, '--body', 'Which one?').request.id, 'aw-r1');
      assert.equal(pd('update', work, '--role', 'builder', '--decision', 'The first').knowledge.id, 'aw-k1');
      assert.equal(pd('ask', 'reviewer', '--role', 'builder', '--work', work, '--body', 'And now?', '--prefix', 'zz').request.id, 'zz-r1');
      assert.equal(pd('handoff', work, '--role', 'builder', '--to', 'reviewer', '--next', 'Check it').request.id, 'aw-r2');
      const home = runCli(dataDir, workDirA, 'local:agent', ['create', '--label', 'ready', '--body', 'Work here']).json.issue.id;
      runCli(dataDir, workDirA, 'local:agent', ['start', '1']);
      assert.equal(home, 'home-1', 'a bare number still means this repository');
    } finally {
      cleanup();
    }
  });

  it('lists as outgoing only what the role sent, also when both roles share one actor', () => {
    const { dataDir, workDirA, cleanup } = makeSandbox();
    try {
      execFileSync(process.execPath, [cliPath, '--data-dir', dataDir, 'init'], { cwd: workDirA });
      const pd = (...args: string[]) => runCli(dataDir, workDirA, 'local:agent', [...args, '--project', 'demo']).json;
      for (const slug of ['builder', 'reviewer']) pd('role', 'put', slug, '--title', slug, '--charter', slug);
      const work = pd('create', '--tool', 'demo', '--label', 'ready', '--body', 'Work').issue.id;
      const asked = pd('ask', 'reviewer', '--role', 'builder', '--work', work, '--body', 'From the builder').request.id;
      const unsigned = pd('ask', 'reviewer', '--work', work, '--body', 'From no role').request.id;
      const requests = (role: string) => {
        const { incoming, outgoing } = pd('context', '--role', role).team_context.requests;
        return { incoming: incoming.map((row: any) => row.id).sort(), outgoing: outgoing.map((row: any) => row.id).sort() };
      };
      assert.deepEqual(requests('builder'), { incoming: [], outgoing: [asked, unsigned].sort() });
      assert.deepEqual(requests('reviewer'), { incoming: [asked, unsigned].sort(), outgoing: [unsigned] });
    } finally {
      cleanup();
    }
  });

  it('completes the full 2-role flow (join, start, update, ask, answer, handoff, replacement resume, done) with zero manual patrol, zero custom tags, and zero duplicate posts', () => {
    const { dataDir, workDirA, workDirB, cleanup } = makeSandbox();
    try {
      const project = 'synthetic/team-demo';
      execFileSync(process.execPath, [cliPath, '--data-dir', dataDir, 'init'], { cwd: workDirA });
      const epic = runCli(dataDir, workDirA, 'local:owner', [
        'create', '--tool', 'demo', '--project', project, '--type', 'epic', '--body', 'Goal: Deliver widget parser v1',
      ]).json.issue;
      const work1 = runCli(dataDir, workDirA, 'local:owner', [
        'create', '--tool', 'demo', '--project', project, '--parent', epic.id, '--label', 'ready', '--label', 'role:builder', '--body', 'Implement widget tokenizer',
      ]).json.issue;
      const work2 = runCli(dataDir, workDirA, 'local:owner', [
        'create', '--tool', 'demo', '--project', project, '--parent', epic.id, '--label', 'ready', '--label', 'role:builder', '--body', 'Add parser benchmarks',
      ]).json.issue;
      runCli(dataDir, workDirA, 'local:owner', ['role', 'put', 'builder', '--project', project, '--title', 'Builder', '--charter', 'Implement parser features']);
      runCli(dataDir, workDirA, 'local:owner', ['role', 'put', 'reviewer', '--project', project, '--title', 'Reviewer', '--charter', 'Review parser changes']);

      let totalCalls = 0;
      let totalBytes = 0;
      const track = (cwd: string, actor: string, args: string[], env: Record<string, string> = {}) => {
        const res = runCli(dataDir, cwd, actor, args, env);
        totalCalls += 1;
        totalBytes += res.bytes;
        return res.json;
      };

      // 1. Join in ONE call (builder)
      const joinCtx = track(workDirA, 'local:builder-a', ['context', '--project', project, '--role', 'builder']);
      assert.equal(joinCtx.team_context.goals.length, 1);
      assert.equal(joinCtx.team_context.role.slug, 'builder');
      assert.ok(joinCtx.team_context.next.some((n: any) => n.id === work1.id));

      // 2. Start & update work1 (no manual incarnation, version, or claim proof)
      const started1 = track(workDirA, 'local:builder-a', ['start', work1.id, '--project', project, '--role', 'builder']);
      assert.equal(started1.started, 'work');
      assert.equal(started1.work.status, 'in_progress');

      const updated1 = track(workDirA, 'local:builder-a', [
        'update', work1.id, '--project', project, '--role', 'builder',
        '--note', 'Literal scanning implemented',
        '--next', 'Confirm empty-input contract with reviewer',
        '--decision', 'Tokenize identifiers ASCII-only',
        '--reason', 'Matches grammar v1',
        '--source-ref', 'spec:grammar-v1',
      ]);
      assert.equal(updated1.work_state.next_step, 'Confirm empty-input contract with reviewer');
      assert.equal(updated1.knowledge.kind, 'decision');

      // 3. Ask reviewer (even while reviewer role is currently unheld!) and continue work2
      const asked = track(workDirA, 'local:builder-a', [
        'ask', 'reviewer', '--project', project, '--role', 'builder', '--work', work1.id,
        '--body', 'Should empty input return [] or throw?',
      ]);
      const askReqId = asked.request.id;
      assert.match(askReqId, /^pd-r\d+$/);

      const started2 = track(workDirA, 'local:builder-a', ['start', work2.id, '--project', project, '--role', 'builder']);
      assert.equal(started2.work.id, work2.id);

      // 4. Reviewer joins from a DIFFERENT working directory (workDirB), sees ask immediately in ONE context call, accepts & answers
      const revCtx = track(workDirB, 'local:reviewer-a', ['context', '--project', project, '--role', 'reviewer']);
      assert.equal(revCtx.team_context.requests.incoming.length, 1);
      assert.equal(revCtx.team_context.requests.incoming[0].id, askReqId);
      assert.equal(revCtx.team_context.notifications.unread_count, 1);
      // Display in context must NOT mark read!
      const revCtxAgain = runCli(dataDir, workDirB, 'local:reviewer-a', ['context', '--project', project, '--role', 'reviewer']).json;
      assert.equal(revCtxAgain.team_context.notifications.unread_count, 1);

      const acceptedAsk = track(workDirB, 'local:reviewer-a', ['start', askReqId, '--project', project, '--role', 'reviewer']);
      assert.equal(acceptedAsk.request.state, 'accepted');
      const answeredAsk = track(workDirB, 'local:reviewer-a', ['done', askReqId, '--project', project, '--role', 'reviewer', '--result', 'Return [] for empty input']);
      assert.equal(answeredAsk.request.state, 'answered');

      // Answering a question must NOT close the original work issue!
      const showWork1 = runCli(dataDir, workDirA, 'local:builder-a', ['show', work1.id]).json;
      assert.equal(showWork1.issue.status, 'in_progress');

      // 5. Builder receives answer notification automatically on its next normal operation (handoff), zero manual patrol!
      const handedOff = track(workDirA, 'local:builder-a', [
        'handoff', work1.id, '--project', project, '--role', 'builder', '--to', 'reviewer',
        '--next', 'Verify edge cases and close', '--evidence', 'unit tests: 12 passed',
      ]);
      const handoffReqId = handedOff.request.id;
      assert.equal(handedOff.request.state, 'open');
      assert.ok(handedOff.notifications.items.some((n: any) => n.kind === 'request_answered' && n.ref_id === askReqId));

      // 6. Original reviewer stops abruptly; replacement (reviewer-b, brand new actor & session, zero prior chat) resumes in ONE context call
      const replCtx = track(workDirB, 'local:reviewer-b', ['context', '--project', project, '--role', 'reviewer']);
      assert.ok(replCtx.team_context.requests.incoming.some((r: any) => r.id === handoffReqId && r.kind === 'handoff'));
      assert.ok(replCtx.team_context.knowledge.some((k: any) => k.summary === 'Tokenize identifiers ASCII-only'));

      // Replacement accepts handoff -> atomic ownership transfer (claim + role:reviewer + in_progress)
      const acceptedHandoff = track(workDirB, 'local:reviewer-b', ['start', handoffReqId, '--project', project, '--role', 'reviewer']);
      assert.equal(acceptedHandoff.request.state, 'accepted');
      assert.ok(acceptedHandoff.work.labels.includes('role:reviewer'));

      // 7. Replacement completes work1 -> closes work1, releases claim, notifies builder, leaves epic Goal OPEN!
      const finished = track(workDirB, 'local:reviewer-b', [
        'done', work1.id, '--project', project, '--role', 'reviewer',
        '--result', 'Edge cases verified', '--evidence', 'all 18 tests green',
      ]);
      assert.equal(finished.work.status, 'closed');
      assert.equal(finished.work.released, true);

      const epicAfter = runCli(dataDir, workDirA, 'local:owner', ['show', epic.id]).json;
      assert.equal(epicAfter.issue.status, 'open', 'Completing one work issue must never close the standing Goal epic');

      // Builder sees completion notification on next normal call
      const builderDone2 = track(workDirA, 'local:builder-a', ['done', work2.id, '--project', project, '--role', 'builder', '--result', 'Benchmarks added']);
      assert.ok(builderDone2.notifications.items.some((n: any) => n.kind === 'work_done' && n.work_id === work1.id));

      // Verify dramatic reduction vs legacy baseline (35 calls -> 12 calls here including extra work2)
      assert.ok(totalCalls <= 13, `Expected <= 13 total calls across full flow, got ${totalCalls}`);
      // Ten to twelve calls fit well inside one context window. A larger answer is a cost every agent pays on every turn.
      assert.ok(totalBytes <= 40_000, `Expected at most 40000 bytes across the flow, got ${totalBytes}`);
    } finally {
      cleanup();
    }
  });

  it('enforces exclusive start across two concurrent independent local processes with zero network', async () => {
    const { dataDir, workDirA, workDirB, cleanup } = makeSandbox();
    try {
      const project = 'synthetic/race-demo';
      execFileSync(process.execPath, [cliPath, '--data-dir', dataDir, 'init'], { cwd: workDirA });
      const w1 = runCli(dataDir, workDirA, 'local:owner', ['create', '--tool', 'demo', '--project', project, '--label', 'ready', '--body', 'Contested work']).json.issue;
      const w2 = runCli(dataDir, workDirA, 'local:owner', ['create', '--tool', 'demo', '--project', project, '--label', 'ready', '--body', 'Fallback ready work']).json.issue;

      const [r1, r2] = await Promise.allSettled([
        runCliRaw(dataDir, workDirA, 'local:agent-1', ['start', w1.id, '--project', project]),
        runCliRaw(dataDir, workDirB, 'local:agent-2', ['start', w1.id, '--project', project]),
      ]);

      const successes = [r1, r2].filter((r) => r.status === 'fulfilled');
      const failures = [r1, r2].filter((r) => r.status === 'rejected') as PromiseRejectedResult[];
      assert.equal(successes.length, 1, 'Exactly one concurrent process must acquire the work');
      assert.equal(failures.length, 1, 'The losing process must fail cleanly');
      const errJson = JSON.parse(String(failures[0]!.reason.stderr));
      assert.equal(errJson.error.code, 'claim_conflict');
      assert.ok(errJson.error.details.next_candidates.some((c: any) => c.id === w2.id), 'Conflict must suggest next ready candidate');
    } finally {
      cleanup();
    }
  });

  it('rejects stale sessions, unauthorized agent writes, cross-project reads, and handles replay/decline/cancel/return/retract safely', async () => {
    const { dataDir, workDirA, cleanup } = makeSandbox();
    try {
      initializeStore({ directory: dataDir, cwd: workDirA });
      const store = openStore({ directory: dataDir, cwd: workDirA });
      try {
        const exec = (op: unknown, actor: string, kind: 'human' | 'agent' = 'human') =>
          executeOperation(store.db, parseOperation(op), { id: actor, kind });

        const pA = 'proj/alpha';
        const pB = 'proj/beta';
        const wA = (await exec({ op: 'create', prefix: 'pd', tool: 't', project: pA, body: 'Alpha task', labels: ['ready'], request_id: randomUUID() }, 'local:owner') as any).issue;
        const wUnready = (await exec({ op: 'create', prefix: 'pd', tool: 't', project: pA, body: 'Unready task', request_id: randomUUID() }, 'local:owner') as any).issue;
        const wB = (await exec({ op: 'create', prefix: 'pd', tool: 't', project: pB, body: 'Beta task', labels: ['ready'], request_id: randomUUID() }, 'local:owner') as any).issue;

        for (const slug of ['builder', 'reviewer']) await exec({ op: 'role_put', project: pA, slug, title: slug, charter: slug, request_id: randomUUID() }, 'local:owner');

        const sess1 = randomUUID();
        const sess2 = randomUUID();

        // Role name grants no privilege: agent cannot start unready issue even with --role
        await assert.rejects(
          exec({ op: 'team_start', project: pA, target: wUnready.id, role: 'lead', session_id: sess1, request_id: randomUUID() }, 'local:agent-1', 'agent'),
          (err: any) => err.code === 'not_ready',
        );

        // Cross-project isolation: cannot access wB from pA
        await assert.rejects(
          exec({ op: 'team_start', project: pA, target: wB.id, session_id: sess1, request_id: randomUUID() }, 'local:agent-1', 'agent'),
          (err: any) => err.code === 'not_found',
        );

        // Idempotent replay with identical request_id vs conflict on changed payload
        const startReqId = randomUUID();
        const startOp = { op: 'team_start', project: pA, target: wA.id, role: 'builder', session_id: sess1, request_id: startReqId };
        const firstStart = await exec(startOp, 'local:agent-1', 'agent');
        const replayedStart = await exec(startOp, 'local:agent-1', 'agent');
        assert.deepEqual(replayedStart, firstStart);
        await assert.rejects(
          exec({ ...startOp, role: 'reviewer' }, 'local:agent-1', 'agent'),
          (err: any) => err.code === 'request_id_conflict',
        );

        // Stale/different session cannot update work held by sess1
        await assert.rejects(
          exec({ op: 'team_update', project: pA, work_id: wA.id, session_id: sess2, note: 'Stale write', request_id: randomUUID() }, 'local:agent-1', 'agent'),
          (err: any) => err.code === 'claim_required',
        );

        // Knowledge creation, superseding, and retraction
        const u1 = await exec({
          op: 'team_update', project: pA, work_id: wA.id, role: 'builder', session_id: sess1,
          knowledge: { kind: 'decision', summary: 'Use parser v1', source_ref: 'adr:001' },
          request_id: randomUUID(),
        }, 'local:agent-1', 'agent') as any;
        const k1 = u1.knowledge.id;

        const u2 = await exec({
          op: 'team_update', project: pA, work_id: wA.id, role: 'builder', session_id: sess1,
          knowledge: { kind: 'decision', summary: 'Use parser v2', supersedes_id: k1, reason: 'Faster' },
          request_id: randomUUID(),
        }, 'local:agent-1', 'agent') as any;
        const k2 = u2.knowledge.id;

        const ctxAfterSupersede = await exec({ op: 'team_context', project: pA, role: 'builder' }, 'local:agent-1', 'agent') as any;
        assert.deepEqual(ctxAfterSupersede.team_context.knowledge.map((k: any) => k.id), [k2]);

        await exec({
          op: 'team_update', project: pA, work_id: wA.id, role: 'builder', session_id: sess1,
          retract_knowledge_id: k2, retract_reason: 'Counterexample found',
          request_id: randomUUID(),
        }, 'local:agent-1', 'agent');
        const ctxAfterRetract = await exec({ op: 'team_context', project: pA, role: 'builder' }, 'local:agent-1', 'agent') as any;
        assert.equal(ctxAfterRetract.team_context.knowledge.length, 0);

        // Handoff decline keeps ownership with sender; cancel before accept works; return after accept releases claim
        const h1 = (await exec({
          op: 'team_handoff', project: pA, work_id: wA.id, to_role: 'reviewer', from_role: 'builder',
          next_step: 'Review', session_id: sess1, request_id: randomUUID(),
        }, 'local:agent-1', 'agent') as any).request;
        await exec({
          op: 'team_done', project: pA, target: h1.id, role: 'reviewer', session_id: sess2,
          outcome: 'decline', reason: 'Missing tests', request_id: randomUUID(),
        }, 'local:agent-2', 'agent');
        // Sender still holds claim and can update
        await exec({ op: 'team_update', project: pA, work_id: wA.id, session_id: sess1, note: 'Added tests', request_id: randomUUID() }, 'local:agent-1', 'agent');

        const h2 = (await exec({
          op: 'team_handoff', project: pA, work_id: wA.id, to_role: 'reviewer', from_role: 'builder',
          next_step: 'Review again', session_id: sess1, request_id: randomUUID(),
        }, 'local:agent-1', 'agent') as any).request;
        await exec({ op: 'team_start', project: pA, target: h2.id, role: 'reviewer', session_id: sess2, request_id: randomUUID() }, 'local:agent-2', 'agent');
        // Sender can no longer cancel after acceptance
        await assert.rejects(
          exec({ op: 'team_done', project: pA, target: h2.id, role: 'builder', session_id: sess1, outcome: 'cancel', request_id: randomUUID() }, 'local:agent-1', 'agent'),
          (err: any) => err.code === 'request_already_accepted',
        );
        // Recipient returns handoff -> releases claim cleanly
        const returned = await exec({
          op: 'team_done', project: pA, target: h2.id, role: 'reviewer', session_id: sess2,
          outcome: 'return', reason: 'Needs rebase', request_id: randomUUID(),
        }, 'local:agent-2', 'agent') as any;
        assert.equal(returned.request.state, 'returned');

        // Explicit ack advances read cursor monotonically
        const beforeAck = await exec({ op: 'team_context', project: pA, role: 'builder' }, 'local:agent-1', 'agent') as any;
        const latestSeq = beforeAck.team_context.notifications.latest_seq;
        assert.ok(latestSeq > 0);
        await exec({ op: 'team_start', project: pA, target: wA.id, role: 'builder', session_id: sess1, ack_seq: latestSeq, request_id: randomUUID() }, 'local:agent-1', 'agent');
        const afterAck = await exec({ op: 'team_context', project: pA, role: 'builder' }, 'local:agent-1', 'agent') as any;
        assert.equal(afterAck.team_context.notifications.acked_seq, latestSeq);
        assert.equal(afterAck.team_context.notifications.unread_count, 0);
      } finally {
        store.close();
      }
    } finally {
      cleanup();
    }
  });

  it('upgrades a canonical schema 16 store to schema 17 losslessly and round-trips snapshot v14', async () => {
    const { dataDir, workDirA, cleanup } = makeSandbox();
    const restoredDir = mkdtempSync(join(tmpdir(), 'pd-team-restored-'));
    chmodSync(restoredDir, 0o700);
    try {
      const dbPath = join(dataDir, 'polylinedb.sqlite');
      const rawDb = new DatabaseSync(dbPath);
      rawDb.exec(SCHEMA_V16_SQL);
      rawDb.exec(`INSERT INTO issues(id,parent_id,sort_key,tool,project,body,status,type,priority,labels_json,created_at,created_by,updated_at,updated_by)
        VALUES ('pd-1', NULL, 'pd-0000000000000001', 'demo', 'legacy/proj', 'Existing v16 task', 'open', 'task', 2, '["ready"]', '2026-12-20T00:00:00.000Z', 'local:owner', '2026-12-20T00:00:00.000Z', 'local:owner')`);
      rawDb.exec(`INSERT INTO counters(scope,last_number) VALUES ('pd', 1)`);
      rawDb.close();
      chmodSync(dbPath, 0o600);

      const upgraded = upgradeStore({ directory: dataDir, cwd: workDirA });
      assert.equal(upgraded.result, 'upgraded');
      assert.equal(upgraded.version, 17);

      const store = openStore({ directory: dataDir, cwd: workDirA });
      try {
        const sess = randomUUID();
        await executeOperation(store.db, parseOperation({
          op: 'role_put', project: 'legacy/proj', slug: 'reviewer', title: 'Reviewer', charter: 'Review', request_id: randomUUID(),
        }), 'local:owner');
        await executeOperation(store.db, parseOperation({
          op: 'team_start', project: 'legacy/proj', target: 'pd-1', role: 'builder', session_id: sess, request_id: randomUUID(),
        }), { id: 'local:builder', kind: 'agent' });
        await executeOperation(store.db, parseOperation({
          op: 'team_ask', project: 'legacy/proj', to_role: 'reviewer', from_role: 'builder', work_id: 'pd-1', body: 'Migrated ask', request_id: randomUUID(),
        }), { id: 'local:builder', kind: 'agent' });

        const snap = store.exportSnapshot();
        assert.equal(snap.version, 14);
        assert.equal(snap.issues.length, 1);
        assert.equal(snap.team_requests.length, 1);
        assert.equal(snap.team_notifications.length, 1);

        initializeStore({ directory: restoredDir, cwd: workDirA });
        const restored = openStore({ directory: restoredDir, cwd: workDirA });
        try {
          const imported = restored.importSnapshot(snap);
          assert.equal(imported.result, 'imported');
          assert.equal(imported.team_requests, 1);
          // Re-import is idempotent
          const again = restored.importSnapshot(snap);
          assert.equal(again.result, 'already_present');
          assert.equal(canonicalSnapshot(restored.exportSnapshot()), canonicalSnapshot(snap));
        } finally {
          restored.close();
        }
      } finally {
        store.close();
      }
    } finally {
      cleanup();
      rmSync(restoredDir, { recursive: true, force: true });
    }
  });
});
