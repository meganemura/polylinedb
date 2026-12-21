// A process killed around its team write leaves the write whole or absent, and the same call afterwards applies it once.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initializeStore, openStore } from '../src/local-store/index.ts';
import { executeOperation, parseOperation } from '../src/records/index.ts';

const child = new URL('./fixtures/team-crash-child.ts', import.meta.url).pathname;

test('a process killed before or after its team write leaves no part of it, and a retry applies it once', async t => {
  const root = mkdtempSync(join(tmpdir(), 'pd-team-crash-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const location = { directory: join(root, 'store') };
  initializeStore(location);
  const project = 'crash/team';
  const within = async <T>(use: (db: ReturnType<typeof openStore>['db']) => Promise<T>): Promise<T> => {
    const store = openStore(location);
    try { return await use(store.db); } finally { store.close(); }
  };
  const run = (value: Record<string, unknown>): Promise<any> => within(db => executeOperation(db, parseOperation(value), 'local:operator'));
  const writes = () => within(async db => (await db.batch([{ params: [], sql: `SELECT
    (SELECT COUNT(*) FROM team_op_receipts) AS receipts, (SELECT COUNT(*) FROM team_requests) AS requests, (SELECT COUNT(*) FROM team_notifications) AS notifications,
    (SELECT COUNT(*) FROM comments) AS comments, (SELECT COUNT(*) FROM claim_requests) AS claims, (SELECT COUNT(*) FROM team_knowledge) AS knowledge,
    (SELECT COALESCE(SUM(revision), 0) FROM issue_claims) AS revisions, (SELECT COALESCE(SUM(status_v + labels_v), 0) FROM issues) AS versions` }]))[0]!.rows[0]);
  for (const slug of ['builder', 'reviewer']) await run({ op: 'role_put', project, slug, title: slug, charter: slug, request_id: randomUUID() });

  for (const moment of ['before', 'after'] as const) {
    const { issue } = await run({ op: 'create', prefix: 'pd', tool: 'crash', project, body: 'Work', labels: ['ready'], request_id: randomUUID() });
    const sender = randomUUID();
    const recipient = randomUUID();
    let offered = '';
    const steps: [string, () => Record<string, unknown>][] = [
      ['start', () => ({ op: 'team_start', target: issue.id, session_id: sender })],
      ['update', () => ({ op: 'team_update', work_id: issue.id, session_id: sender, note: 'n', blocker: 'b', knowledge: { kind: 'decision', summary: 'd' } })],
      ['ask', () => ({ op: 'team_ask', work_id: issue.id, session_id: sender, to_role: 'reviewer', body: 'q' })],
      ['handoff', () => ({ op: 'team_handoff', work_id: issue.id, session_id: sender, to_role: 'reviewer', from_role: 'builder', next_step: 'n' })],
      ['acceptance', () => ({ op: 'team_start', target: offered, session_id: recipient, role: 'reviewer' })],
      ['completion', () => ({ op: 'team_done', target: issue.id, session_id: recipient, role: 'reviewer', result: 'r' })],
    ];
    for (const [name, step] of steps) {
      const operation = { project, request_id: randomUUID(), ...step() };
      const before = await writes();
      const killed = spawnSync(process.execPath, [child, location.directory, moment, JSON.stringify(operation)], { encoding: 'utf8' });
      assert.equal(killed.signal, 'SIGKILL', `${name}: ${killed.stderr}`);
      const left = await writes();
      if (moment === 'before') assert.deepEqual(left, before, `${name}: a write that did not commit left nothing`);
      else assert.notDeepEqual(left, before, `${name}: the write committed`);
      const answer = await run(operation);
      const settled = await writes();
      if (moment === 'after') assert.deepEqual(settled, left, `${name}: the retry wrote nothing more`);
      assert.equal(Number(settled!.receipts), Number(before!.receipts) + 1, `${name}: applied once`);
      if (name === 'handoff') offered = answer.request.id;
    }
  }
});
