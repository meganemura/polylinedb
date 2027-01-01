// Subprocesses verify the executable contract against real persistent storage.
import assert from 'node:assert/strict';
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { DatabaseSync } from 'node:sqlite';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { retireSource } from '../scripts/d1-additive-merge.ts';
import { openStore } from '../src/local-store/index.ts';
import { unexpectedErrorGuidance } from '../src/cli-diagnostics.ts';
import { assertSnapshot } from './fixtures/snapshot.ts';

const executable = fileURLToPath(new URL('../src/cli.ts', import.meta.url));
function isolatedEnvironment(cwd: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, XDG_CONFIG_HOME: join(cwd, '..', 'config-home') };
  delete env.POLYLINEDB_ACTOR;
  delete env.POLYLINEDB_ACTOR_KIND;
  delete env.POLYLINEDB_DATA_DIR;
  delete env.POLYLINEDB_CONNECTION;
  delete env.POLYLINEDB_SESSION_ID;
  return env;
}
function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'polylinedb-cli-'));
  const cwd = join(root, 'work');
  const directory = join(root, 'store');
  mkdirSync(cwd);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  function run(args: string[], options: { status?: number; input?: string; actor?: boolean; env?: NodeJS.ProcessEnv; raw?: boolean } = {}) {
    const env = { ...isolatedEnvironment(cwd), ...options.env };
    const result = spawnSync(process.execPath, [executable, '--data-dir', directory, ...(options.actor === false ? [] : ['--actor', 'local:test']), ...args], {
      cwd, encoding: 'utf8', input: options.input,
      env,
    });
    assert.equal(result.status, options.status ?? 0, result.stderr);
    const output = result.status === 0 ? result.stdout : result.stderr;
    assert.equal(result.status === 0 ? result.stderr.replace(/^.*ExperimentalWarning.*\n(?:.*\n)?/gm, '') : result.stdout, '');
    return options.raw ? result.stdout : JSON.parse(output);
  }
  return { root, cwd, directory, run };
}
function startCommand(cwd: string, directory: string, args: readonly string[]) {
  const child = spawn(process.execPath, [executable, '--data-dir', directory, '--actor', 'local:bench', ...args], {
    cwd, env: isolatedEnvironment(cwd),
  });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk: string) => { stdout += chunk; });
  child.stderr.on('data', (chunk: string) => { stderr += chunk; });
  return new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve, reject) => {
    child.on('error', reject);
    child.on('close', status => resolve({ status, stdout, stderr: stderr.replace(/^.*ExperimentalWarning.*\n(?:.*\n)?/gm, '') }));
  });
}
function retire(directory: string, connectionName = 'archive'): DatabaseSync {
  const database = new DatabaseSync(join(directory, 'polylinedb.sqlite'));
  try {
    database.exec('BEGIN IMMEDIATE');
    retireSource(database, connectionName);
    database.exec('COMMIT');
    return database;
  } catch (error) { database.close(); throw error; }
}

test('local report reads a project and saved observations without changing the store', t => {
  const {run,directory}=fixture(t);
  const args=['report','--project','demo','--from','1','--until','100'];
  run(['init']);
  const {issue}=run(['create','--tool','test','--project','demo','--body','private content']);
  run(['create','--tool','test','--project','other','--body','private content']);
  const path=join(directory,'polylinedb.sqlite');
  const before=readFileSync(path);
  const saved={project:'demo',ready_snapshot:{observed:50,count:1,ids:[issue.id]}};
  const result=run([...args,'--file','-'],{actor:false,input:JSON.stringify([saved])});
  assert.deepEqual(result.ready_snapshot.ids,[issue.id]);
  assert.deepEqual(result.ready_history,[saved.ready_snapshot]);
  assert.ok(!JSON.stringify(result).includes('private content'));
  assert.equal(run([...args,'--file','-'],{status:2,input:'[{}]'}).error.code,'invalid_input');
  assert.equal(run([...args.slice(0,-1),'1'],{status:2}).error.code,'invalid_input');
  assert.deepEqual(readFileSync(path),before);
});

test('CLI persists issues, exposes conflicts, and appends comments', t => {
  const { run, cwd } = fixture(t);
  const initialized = run(['init']);
  assert.deepEqual(run(['init']), initialized);
  assert.deepEqual(readdirSync(cwd), []);
  const { issue } = run(['create', '--tool', 'codex', '--project', 'demo', '--body-file', '-', '--label', 'urgent', '--json'], { input: 'first body\n' });
  assert.equal(issue.body, 'first body\n');
  assert.equal(issue.created_by, 'local:test');
  assert.deepEqual(run(['show', issue.id]).issue, issue);
  const changed = run(['update', issue.id, '--body', 'new body', '--expect', 'body=1']).issue;
  assert.equal(changed.versions.body, 2);
  const stale = run(['update', issue.id, '--body', 'stale', '--expect', 'body=1'], { status: 4 });
  assert.equal(stale.error.code, 'conflict');
  assert.equal(run(['update', issue.id, '--priority', '0', '--expect', 'priority=1']).issue.priority, 0);
  const comment = run(['comment', issue.id, '--body', 'needle comment']).comment;
  assert.equal(comment.body, 'needle comment');
  assert.equal(run(['show', issue.id]).comments.length, 1);
  assert.equal(run(['search', 'needle']).issues[0].id, issue.id);
  assert.deepEqual(run(['search', 'needle']).matches, [{ issue_id: issue.id, location: 'comment', comment_id: comment.id, excerpt: 'needle comment' }]);
  assert.equal(run(['list', '--label', 'urgent', '--tool', 'codex']).issues.length, 1);
  assert.equal(run(['close', issue.id, '--expected', '1']).issue.status, 'closed');
  assert.equal(run(['reopen', issue.id, '--expected', '2']).issue.status, 'open');
  assert.deepEqual(run(['show', '48'], { status: 3 }).error, {
    code: 'not_found', message: 'Issue was not found',
    details: { id: 'pd-48', prefix: 'pd', prefix_source: 'builtin' },
  });
  assert.deepEqual(run(['--prefix', 'alt', 'comment', '49', '--body', 'missing'], { status: 3 }).error, {
    code: 'not_found', message: 'Issue was not found',
    details: { id: 'alt-49', prefix: 'alt', prefix_source: 'flag' },
  });
  assert.deepEqual(run(['create', '--tool', 'codex', '--project', 'demo', '--body', 'child', '--parent', '50'], { status: 3 }).error, {
    code: 'not_found', message: 'Issue was not found',
    details: { id: 'pd-50', prefix: 'pd', prefix_source: 'builtin' },
  });
  assert.deepEqual(run(['show', 'pd-51'], { status: 3 }).error, {
    code: 'not_found', message: 'Issue was not found', details: { id: 'pd-51' },
  });
});
test('CLI reads the change feed with repeated filters, paging, and cursor errors', t => {
  const { run } = fixture(t);
  run(['init']);
  for (const project of ['feed', 'feed', 'other']) run(['create', '--tool', 'codex', '--project', project, '--body', 'issue']);
  run(['comment', '2', '--body', 'noted']);
  run(['dependency_add', '--dependent', '2', '--blocker', '1', '--expected-revision', '1']);
  const all = run(['changes', '--since', '0']);
  assert.deepEqual(all.changes.map(({ seq, issue_id, kind, actor }: { seq: number; issue_id: string; kind: string; actor: string }) => [seq, issue_id, kind, actor]), [
    [1, 'pd-1', 'created', 'local:test'], [2, 'pd-2', 'created', 'local:test'], [3, 'pd-3', 'created', 'local:test'],
    [4, 'pd-2', 'commented', 'local:test'], [5, 'pd-2', 'dependency_added', 'local:test'],
  ]);
  assert.equal(all.next_since, 5);
  const first = run(['changes', '--since', '0', '--limit', '2']);
  assert.deepEqual([first.changes.map((change: { seq: number }) => change.seq), first.next_since], [[1, 2], 2]);
  const rest = run(['changes', '--since', String(first.next_since), '--incarnation', all.incarnation, '--limit', '3']);
  assert.deepEqual([rest.changes.map((change: { seq: number }) => change.seq), rest.next_since], [[3, 4, 5], 5]);
  const filtered = run(['changes', '--since', '0', '--issue', '2', '--issue', 'pd-3', '--kind', 'created', '--kind', 'commented']);
  assert.deepEqual(filtered.changes.map((change: { seq: number }) => change.seq), [2, 3, 4]);
  assert.deepEqual(run(['changes', '--since', '0', '--project', 'other']).changes.map((change: { seq: number }) => change.seq), [3]);
  assert.equal(run(['changes'], { status: 2 }).error.code, 'invalid_input');
  assert.equal(run(['changes', '--since', '3'], { status: 2 }).error.message, 'incarnation is required when since is greater than 0');
  assert.equal(run(['changes', '--since', '6', '--incarnation', all.incarnation], { status: 2 }).error.code, 'invalid_input');
  assert.equal(run(['changes', '--since', '0', '--kind', 'reclaimed'], { status: 2 }).error.code, 'invalid_input');
  assert.equal(run(['changes', '--since', '0', '--since', '1'], { status: 2 }).error.message, 'Duplicate flag --since');
  assert.deepEqual(run(['changes', '--since', '3', '--incarnation', 'f'.repeat(32)], { status: 4 }).error, {
    code: 'incarnation_mismatch', message: 'The store incarnation changed. Read the state again, then continue from next_since.',
    details: { incarnation: all.incarnation, next_since: 5 },
  });
});
test('CLI wait returns a new commit within about 2 seconds and a timeout cursor writes nothing', async t => {
  const { run, cwd, directory } = fixture(t);
  run(['init']);
  run(['create', '--tool', 'codex', '--project', 'feed', '--body', 'issue']);
  const digest = () => {
    const database = new DatabaseSync(join(directory, 'polylinedb.sqlite'), { readOnly: true });
    try {
      const tables = database.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all();
      return JSON.stringify(tables.map(table => [String(table.name), database.prepare(`SELECT * FROM "${String(table.name)}"`).all()]));
    } finally { database.close(); }
  };
  const present = run(['wait', '--since', '0', '--timeout', '5', '--kind', 'created']);
  assert.deepEqual(present.changes.map((change: { kind: string }) => change.kind), ['created']);
  const before = digest();
  const quietStarted = Date.now();
  const quiet = run(['wait', '--since', String(present.next_since), '--incarnation', present.incarnation, '--timeout', '1', '--kind', 'commented']);
  const quietMs = Date.now() - quietStarted;
  assert.deepEqual(quiet.changes, []);
  assert.equal(quiet.next_since, present.next_since);
  assert.equal(quiet.incarnation, present.incarnation);
  assert.ok(quietMs < 2000, `timeout returned in ${quietMs}ms`);
  assert.equal(digest(), before);
  assert.equal(run(['wait', '--since', '0'], { status: 2 }).error.message, 'Wait requires --timeout');
  assert.equal(run(['wait', '--timeout', '1'], { status: 2 }).error.message, 'Wait requires --since');
  const pending = startCommand(cwd, directory, ['wait', '--since', String(quiet.next_since), '--incarnation', quiet.incarnation, '--timeout', '5', '--kind', 'commented']);
  await delay(1200);
  const committedAt = Date.now();
  run(['comment', '1', '--body', 'while waiting']);
  const finished = await pending;
  const waitedMs = Date.now() - committedAt;
  assert.equal(finished.status, 0, finished.stderr);
  assert.equal(finished.stderr, '');
  const matched = JSON.parse(finished.stdout);
  assert.ok(waitedMs < 2000, `wait returned ${waitedMs}ms after the comment`);
  assert.deepEqual(matched.changes.map((change: { kind: string }) => change.kind), ['commented']);
  const continued = run(['wait', '--since', String(matched.next_since), '--incarnation', matched.incarnation, '--timeout', '0', '--kind', 'commented']);
  assert.deepEqual(continued.changes, []);
  assert.equal(continued.next_since, matched.next_since);
});
test('CLI human reads show full details and comments, safe previews, and page cursors', t => {
  const { run } = fixture(t);
  run(['init']);
  const body = 'Control ESC:\u001b[31m C1:\u0085 DEL:\u007f LS:\u2028 PS:\u2029\n入力';
  const { issue } = run(['create', '--tool', 'editor', '--project', 'parser', '--body', body]);
  const note = run(['comment', issue.id, '--body', '確認しました。\n次へ進みます。']).comment;
  const second = run(['create', '--tool', 'editor', '--project', 'parser', '--body', 'Second issue']).issue;

  const details = run(['show', issue.id, '--human'], { raw: true });
  assert.match(details, /^Issue details\nID pd-1\nStatus open\n/);
  assert.ok(details.includes('Project parser\nLabels (none)\n'));
  assert.ok(details.includes('Body\n  Control ESC:\\u001B[31m C1:\\u0085 DEL:\\u007F LS:\\u2028 PS:\\u2029\n  入力\nComments (1)\n'));
  assert.ok(details.includes('    確認しました。\n    次へ進みます。'));
  assert.equal(details.endsWith('\n'), true);
  assert.equal(details.endsWith('\n\n'), false);
  assert.equal(details.includes('\u001b'), false);

  const firstPage = run(['list', '--limit', '1', '--human'], { raw: true });
  assert.ok(firstPage.startsWith('Issues\npd-1  open  P2  task\n'));
  assert.ok(firstPage.includes('  Project: parser · Tool: editor\n'));
  assert.ok(firstPage.includes('  Body: Control ESC:\\u001B[31m C1:\\u0085 DEL:\\u007F LS:'));
  assert.ok(firstPage.endsWith('\n  pd-1\n'));
  assert.ok(firstPage.includes('More results. Use this value with --after.'));
  const nextPage = run(['list', '--human', '--limit', '1', '--after', 'pd-1'], { raw: true });
  assert.ok(nextPage.startsWith(`Issues\n${second.id}  open  P2  task\n`));
  assert.ok(nextPage.endsWith('\nEnd of results.\n'));
  const matches = run(['search', 'Second issue', '--human'], { raw: true });
  assert.ok(matches.startsWith(`Search matches\n${second.id}  open  P2  task\n`));
  assert.ok(matches.includes('\n  Body: Second issue\n  Matched in body: Second issue\n'));
  const inComment = run(['search', '次へ', '--human'], { raw: true });
  assert.ok(inComment.includes(`\n  Matched in comment ${note.id}: 確認しました。 次へ進みます。\n`));

  const literalAfterTerminator = run(['search', '--', '--human'], { raw: true });
  assert.deepEqual(JSON.parse(literalAfterTerminator).issues, []);
  assert.deepEqual(run(['show', '99', '--human'], { status: 3 }), {
    error: { code: 'not_found', message: 'Issue was not found', details: { id: 'pd-99', prefix: 'pd', prefix_source: 'builtin' } },
  });
  const unobserved = (shown: { claim: object }) => ({ ...shown, claim: { ...shown.claim, observed_at: 0 } });
  assert.deepEqual(unobserved(run(['show', issue.id])), unobserved(run(['--json', 'show', issue.id])));
});
test('CLI rejects unsupported human commands and explicit JSON before opening a store', t => {
  const { run, directory } = fixture(t);
  const unsupported = [
    ['context', '--human'],
    ['auth', 'status', '--human'],
    ['memory', 'context', '--project', 'parser', '--human'],
    ['agent', 'context', 'claude', '--human'],
    ['snapshot', 'convert', '--human'],
    ['claim', 'show', '1', '--human'],
    ['ready', '--human'],
    ['blocked', '--human'],
    ['create', '--tool', 'editor', '--project', 'parser', '--body', 'New issue', '--human'],
  ];
  for (const args of unsupported) {
    const result = run(args, { status: 2 });
    assert.deepEqual(result.error, {
      code: 'invalid_input', message: '--human supports only show, list, search, role show, and role list',
    });
  }
  for (const args of [
    ['show', '1', '--human', '--json'],
    ['--json', 'show', '1', '--human'],
  ]) {
    const result = run(args, { status: 2 });
    assert.deepEqual(result.error, { code: 'invalid_input', message: '--human conflicts with --json' });
  }
  assert.equal(existsSync(directory), false);
});
test('CLI claim sessions, observed incarnation, proof JSON, CAS and immutable retries agree', t => {
  const { run } = fixture(t); run(['init']); run(['create', '--tool', 'test', '--project', 'test', '--body', 'Claim']);
  const inspected = run(['claim', 'show', '1']).claim; assert.equal(inspected.state, 'never_claimed');
  const session = crypto.randomUUID(); const request = crypto.randomUUID();
  const args = ['claim', 'acquire', '1', '--incarnation', inspected.store_incarnation, '--request-id', request, '--agent-label', 'Codex'];
  const acquired = run(args, { env: { POLYLINEDB_SESSION_ID: session } }); const receipt = acquired.claim_receipt; assert.equal(receipt.session_id, session); assert.equal(receipt.agent_label, 'Codex'); assert.equal(receipt.expires_at - receipt.changed_at, 300);
  const proof = JSON.stringify({ issue_id: receipt.issue_id, incarnation: receipt.incarnation, session_id: receipt.session_id, generation: receipt.generation });
  assert.equal(run(['close', '1', '--expected', '1', '--force', '--reason', 'Exception'], { status: 4 }).error.code, 'claim_required');
  assert.equal(run(['update', '1', '--body', 'Changed', '--status', 'in_progress', '--expect', 'body=1', '--expect', 'status=1', '--claim-proof', proof]).issue.versions.status, 2);
  assert.equal(run(['claim', 'renew', '--claim-proof', proof, '--expected-revision', '1', '--ttl', '30']).claim_receipt.revision, 2);
  assert.deepEqual(run([...args, '--session-id', session]), acquired);
  assert.equal(run(['claim', 'release', '--claim-proof', proof, '--expected-revision', '2']).claim_receipt.outcome, 'released');
  assert.equal(run(['claim', 'show', 'pd-1']).claim.state, 'released');
  assert.equal(run(['claim', 'list', '--project', 'test']).claims[0].lease.agent_label, 'Codex');
  assert.equal(run(['close', '1', '--expected', '2', '--claim-proof', proof], { status: 4 }).error.code, 'claim_required');
  const second = run(['claim', 'acquire', '1', '--incarnation', inspected.store_incarnation, '--session-id', crypto.randomUUID()]).claim_receipt;
  const secondProof = JSON.stringify({ issue_id: second.issue_id, incarnation: second.incarnation, session_id: second.session_id, generation: second.generation });
  assert.equal(second.generation, 2); assert.equal(second.revision, 4);
  assert.equal(run(['close', '1', '--expected', '2', '--claim-proof', secondProof]).issue.status, 'closed');
  assert.equal(run(['reopen', '1', '--expected', '3', '--claim-proof', secondProof]).issue.status, 'open');
});
test('CLI claim renew and release accept the acquire receipt as --claim-proof', t => {
  const { run } = fixture(t);
  run(['init']);
  run(['create', '--tool', 'test', '--project', 'test', '--body', 'Claim']);
  const inspected = run(['claim', 'show', '1']).claim;
  const session = crypto.randomUUID();
  const acquired = run(['claim', 'acquire', '1', '--incarnation', inspected.store_incarnation, '--session-id', session, '--agent-label', 'Codex']);
  const receipt = acquired.claim_receipt;
  const renewed = run(['claim', 'renew', '--claim-proof', JSON.stringify(receipt), '--expected-revision', String(receipt.revision), '--ttl', '3600']);
  assert.equal(renewed.claim_receipt.outcome, 'renewed');
  assert.equal(renewed.claim_receipt.revision, 2);
  assert.equal(renewed.claim_receipt.generation, receipt.generation);
  assert.equal(renewed.claim_receipt.session_id, session);
  const released = run(['claim', 'release', '--claim-proof', JSON.stringify(renewed.claim_receipt), '--expected-revision', '2']);
  assert.equal(released.claim_receipt.outcome, 'released');
  assert.equal(released.claim_receipt.generation, receipt.generation);
  assert.equal(released.claim_receipt.session_id, session);
});
test('CLI claim handoff comments the tip and summary, queues the issue, and releases in one call', t => {
  const { run } = fixture(t);
  run(['init']);
  run(['create', '--tool', 'test', '--project', 'test', '--body', 'Handoff', '--label', 'ready']);
  const inspected = run(['claim', 'show', '1']).claim;
  const receipt = run(['claim', 'acquire', '1', '--incarnation', inspected.store_incarnation, '--session-id', crypto.randomUUID()]).claim_receipt;
  const request = crypto.randomUUID();
  const args = ['claim', 'handoff', '--claim-proof', JSON.stringify(receipt), '--expected-revision', String(receipt.revision), '--tip', 'abcdef0', '--summary', 'Enqueued.', '--request-id', request];
  const handed = run(args);
  assert.equal(handed.claim_receipt.outcome, 'released');
  assert.deepEqual(handed.handoff.issue.labels, ['main-wait']);
  assert.deepEqual(handed.handoff.comments.map((comment: { body: string }) => comment.body), ['tip: abcdef0', 'Enqueued.']);
  assert.deepEqual(run(args), handed);
  assert.equal(run(['claim', 'show', '1']).claim.state, 'released');
  assert.equal(run(['claim', 'handoff', '--claim-proof', JSON.stringify(receipt), '--expected-revision', '2', '--tip', 'abcdef0', '--summary', 'a', '--summary-file', 'x'], { status: 2 }).error.message, 'Use either --summary or --summary-file');
});
test('CLI rejects claim flags and malformed proof before opening storage', t => {
  const { run, directory } = fixture(t);
  for (const args of [
    ['init', '--session-id', crypto.randomUUID()], ['claim', 'show', '1', '--ttl', '30'],
    ['claim', 'renew', '--claim-proof', '{', '--expected-revision', '1'],
    ['close', '1', '--expected', '1', '--claim-proof', '{}'], ['claim', 'unknown'],
  ]) assert.equal(run(args, { status: 2 }).error.code, 'invalid_input');
  assert.equal(existsSync(directory), false);
});
test('CLI claim acquire requires a session UUID from --session-id or POLYLINEDB_SESSION_ID before opening storage', t => {
  const { run, directory } = fixture(t);
  assert.deepEqual(run(['claim', 'acquire', '1', '--incarnation', 'f'.repeat(32), '--request-id', crypto.randomUUID()], { status: 2 }).error, {
    code: 'invalid_input', message: 'Claim acquisition requires --session-id or POLYLINEDB_SESSION_ID',
  });
  const proof = JSON.stringify({ issue_id: 'pd-1', incarnation: 'f'.repeat(32), session_id: 'x', generation: 1 });
  assert.deepEqual(run(['claim', 'renew', '--claim-proof', proof, '--expected-revision', '1'], { status: 2 }).error, {
    code: 'invalid_input', message: 'session_id must be a lowercase UUID',
  });
  assert.equal(existsSync(directory), false);
});
test('CLI requires an explicit actor before parsing mutation payloads or opening storage', t => {
  const { run, directory } = fixture(t);
  assert.deepEqual(run(['comment'], { actor: false, status: 2 }).error, {
    code: 'invalid_input', message: 'Invalid arguments for comment',
  });
  assert.equal(existsSync(directory), false);
  const mutations = [
    ['create'], ['comment', 'pd-1'], ['update', 'pd-1'], ['close', 'pd-1'], ['reopen', 'pd-1'],
    ['memory', 'create'], ['memory', 'update', 'pd-m1'], ['memory', 'delete', 'pd-m1'],
    ['dependency', 'add'], ['dependency', 'remove'],
    ['claim', 'acquire', 'pd-1'], ['claim', 'renew'], ['claim', 'release'],
    ['import'], ['upgrade'],
  ];
  for (const args of mutations) {
    assert.deepEqual(run(args, { actor: false, status: 2 }).error, {
      code: 'invalid_input', message: 'An explicit --actor, POLYLINEDB_ACTOR, or repository actor is required',
    });
    assert.equal(existsSync(directory), false);
  }
});
test('CLI owner-waits lists owner waits with direct dependents and keeps them off the ready worklist', t => {
  const { run } = fixture(t);
  run(['init'], { actor: false });
  run(['create', '--tool', 'test', '--project', 'test', '--body', 'Needs the owner', '--label', 'owner-decision']);
  run(['create', '--tool', 'test', '--project', 'test', '--body', 'Waits on the decision']);
  run(['dependency', 'add', '--dependent', 'pd-2', '--blocker', 'pd-1', '--expected-revision', '1']);
  assert.deepEqual(run(['ready'], { actor: false }).issues, []);
  const waits = run(['owner-waits', '--project', 'test'], { actor: false });
  assert.deepEqual(waits.waits.map((wait: { issue: { id: string }; dependents: unknown }) => [wait.issue.id, wait.dependents]), [['pd-1', [{ id: 'pd-2', project: 'test', status: 'open' }]]]);
  assert.deepEqual(run(['owner-waits', '--project', 'other'], { actor: false }).waits, []);
  assert.equal(run(['owner-waits', '--status', 'open'], { actor: false, status: 2 }).error.code, 'invalid_input');
});
test('CLI item verbs ask, answer, meet, and waive, and close names the items that hold it', t => {
  const { run } = fixture(t);
  run(['init'], { actor: false });
  run(['create', '--tool', 'test', '--project', 'test', '--body', 'Pick a format']);
  const asked = run(['item', 'ask', 'pd-1', 'Bare dates or timestamps?', '--option', 'bare date', '--option', 'timestamp', '--recommended', 'bare date']);
  assert.deepEqual([asked.item.n, asked.item.kind, asked.item.options, asked.item.recommended, typeof asked.wait_from.since], [1, 'ask', ['bare date', 'timestamp'], 'bare date', 'number']);
  run(['item', 'check', 'pd-1', 'npm test passes']);
  assert.deepEqual(run(['ready'], { actor: false }).issues, []);
  assert.deepEqual(run(['owner-waits'], { actor: false }).waits.map((wait: { issue: { id: string } }) => wait.issue.id), ['pd-1']);
  const human = run(['show', 'pd-1', '--human'], { raw: true });
  assert.match(human, /Asks and checks \(2 open\)\n  ask 1 · open · by local:test\n    Bare dates or timestamps\?\n    options: bare date \(recommended\), timestamp\n  check 2 · open · by local:test\n    npm test passes\n/);
  assert.equal(run(['item', 'answer', 'pd-1', '1', 'bare date'], { status: 1 }).error.code, 'item_actor_refused', 'the asker does not answer its own ask');
  assert.equal(run(['--actor', 'local:owner', 'item', 'answer', 'pd-1', '1', 'epoch'], { actor: false, status: 2 }).error.code, 'invalid_input');
  const answered = run(['--actor', 'local:owner', 'item', 'answer', 'pd-1', '1', 'bare date', '--note', 'keep it simple'], { actor: false });
  assert.deepEqual([answered.item.state, answered.item.answer, answered.item.note], ['answered', 'bare date', 'keep it simple']);
  assert.equal(run(['--actor', 'local:owner', 'item', 'answer', 'pd-1', '1', 'timestamp'], { actor: false, status: 4 }).error.code, 'item_conflict');
  const refused = run(['close', 'pd-1', '--expected', '1'], { status: 4 }).error;
  assert.equal(refused.code, 'items_open');
  assert.match(refused.message, /check #2 "npm test passes": meet it with evidence \(pd item meet pd-1 2 'EVIDENCE'/);
  assert.equal(run(['--actor', 'local:bot', '--actor-kind', 'agent', 'item', 'waive', 'pd-1', '2', 'not needed'], { actor: false, status: 1 }).error.code, 'item_actor_refused');
  assert.equal(run(['item', 'meet', 'pd-1', '2', 'npm test: 12 pass, 0 fail']).item.state, 'met');
  assert.equal(run(['close', 'pd-1', '--expected', '1']).issue.status, 'closed');
  assert.equal(run(['item', 'meet', 'pd-1', '9', 'x'], { status: 3 }).error.code, 'item_not_found');
});
test('CLI ready and blocked retain local reader fallback, and unknown commands reach command validation', t => {
  const { run } = fixture(t);
  run(['init'], { actor: false });
  run(['create', '--tool', 'test', '--project', 'test', '--body', 'Ready issue']);
  assert.deepEqual(run(['ready'], { actor: false }).issues.map((issue: { id: string }) => issue.id), ['pd-1']);
  assert.deepEqual(run(['blocked'], { actor: false }).issues, []);
  assert.deepEqual(run(['not_an_operation'], { actor: false, status: 2 }).error, {
    code: 'invalid_input', message: 'Unknown command',
  });
});
for (const command of ['acquire', 'renew', 'release']) test(`CLI local claim ${command} requires an explicit actor and preserves both claim tables on rejection`, t => {
  const { run, directory } = fixture(t); run(['init'], { actor: false }); run(['create', '--tool', 'test', '--project', 'test', '--body', 'Actor admission']);
  const incarnation = run(['claim', 'show', '1'], { actor: false }).claim.store_incarnation;
  const acquire = ['claim', 'acquire', '1', '--incarnation', incarnation, '--session-id', crypto.randomUUID()];
  let args = acquire;
  if (command !== 'acquire') {
    const owner = run(acquire, { actor: false, env: { POLYLINEDB_ACTOR: 'local:reader' } }).claim_receipt;
    const proof = JSON.stringify({ issue_id: owner.issue_id, incarnation: owner.incarnation, session_id: owner.session_id, generation: owner.generation });
    args = ['claim', command, '--claim-proof', proof, '--expected-revision', '1'];
  }
  const database = new DatabaseSync(join(directory, 'polylinedb.sqlite'));
  try {
    const before = ['issue_claims', 'claim_requests'].map(table => database.prepare(`SELECT * FROM ${table}`).all());
    const rejected = run(args, { actor: false, status: 2 }); assert.equal(rejected.error.code, 'invalid_input'); assert.match(rejected.error.message, /explicit.*actor/);
    assert.deepEqual(['issue_claims', 'claim_requests'].map(table => database.prepare(`SELECT * FROM ${table}`).all()), before);
    const accepted = run(args, { actor: false, env: { POLYLINEDB_ACTOR: 'local:reader' } }).claim_receipt;
    assert.equal(accepted.actor, 'local:reader'); assert.equal(accepted.outcome, command === 'acquire' ? 'acquired' : command === 'renew' ? 'renewed' : 'released');
  } finally { database.close(); }
});
test('CLI claim mutations accept the explicitly configured repository actor', t => {
  const { run, cwd } = fixture(t); execFileSync('git', ['init', '--quiet', cwd], { env: isolatedEnvironment(cwd) });
  run(['--actor', 'local:repository', 'init', '--tool', 'test', '--project', 'test'], { actor: false });
  run(['create', '--body', 'Repository actor'], { actor: false });
  const incarnation = run(['claim', 'show', '1'], { actor: false }).claim.store_incarnation;
  const owner = run(['claim', 'acquire', '1', '--incarnation', incarnation, '--session-id', crypto.randomUUID()], { actor: false }).claim_receipt;
  assert.equal(owner.actor, 'local:repository');
  const proof = JSON.stringify({ issue_id: owner.issue_id, incarnation: owner.incarnation, session_id: owner.session_id, generation: owner.generation });
  assert.equal(run(['claim', 'renew', '--claim-proof', proof, '--expected-revision', '1'], { actor: false }).claim_receipt.actor, 'local:repository');
  assert.equal(run(['claim', 'release', '--claim-proof', proof, '--expected-revision', '2'], { actor: false }).claim_receipt.actor, 'local:repository');
});

test('CLI rejects invalid arguments before creating storage and actor requires no store', t => {
  const { run, root, cwd } = fixture(t);
  assert.deepEqual(run(['actor'], { actor: false }), { actor: 'local:reader' });
  assert.equal(run(['create', '--tool', 'codex', '--project', 'demo', '--body', 'x'], { status: 2, actor: false }).error.code, 'invalid_input');
  for (const args of [
    ['init', '--unknown'], ['init', '--data-dir'], ['list', '--limit', '1', '--limit', '2'],
    ['show', 'one', 'two'], ['list', '--priority', '1.0'], ['list', '--priority', '-1'],
    ['update', 'id', '--body', 'x'], ['update', 'id', '--body', 'x', '--expect', 'boddy=1'],
    ['update', 'id', '--body', 'x', '--expect', 'body=1', '--expect', 'status=1'],
    ['create', '--tool', 'c', '--project', 'p', '--body', 'x', '--body-file', '-'],
  ]) assert.equal(run(args, { status: 2 }).error.code, 'invalid_input');
  assert.deepEqual(readdirSync(root), ['work']);
  assert.deepEqual(readdirSync(cwd), []);
});

test('CLI prevents repository and symlink storage paths', t => {
  const { root, cwd } = fixture(t);
  mkdirSync(join(cwd, '.git'));
  const alias = join(root, 'alias');
  symlinkSync(cwd, alias);
  for (const directory of [join(cwd, 'state'), join(alias, 'state')]) {
    const result = spawnSync(process.execPath, [executable, 'init', '--data-dir', directory], { cwd, env: isolatedEnvironment(cwd), encoding: 'utf8' });
    assert.notEqual(result.status, 0);
    assert.equal(result.status, 2);
    assert.deepEqual(JSON.parse(result.stderr).error, {
      code: 'invalid_data_directory', message: 'The data directory must be outside the working directory and Git repositories',
      details: { rule: 'working_directory' },
    });
  }
  assert.deepEqual(readdirSync(cwd), ['.git']);
});

test('CLI identifies repository data-directory rejections without exposing paths', t => {
  const { root, cwd } = fixture(t);
  git(root, ['init', '--quiet']);
  const configRoot = mkdtempSync(join(tmpdir(), 'polylinedb-cli-config-'));
  const otherRoot = mkdtempSync(join(tmpdir(), 'polylinedb-other-checkout-'));
  t.after(() => rmSync(configRoot, { recursive: true, force: true }));
  t.after(() => rmSync(otherRoot, { recursive: true, force: true }));
  const env = { XDG_CONFIG_HOME: join(configRoot, 'config') };
  const siblingStore = join(root, 'sibling-store');
  const sibling = plainCli(cwd, ['--data-dir', siblingStore, 'show', '1'], { status: 2, env }).error;
  assert.deepEqual(sibling, {
    code: 'invalid_data_directory', message: 'The data directory must be outside the working directory and Git repositories',
    details: { rule: 'git_repository' },
  });

  mkdirSync(join(otherRoot, '.git'));
  const checkout = plainCli(cwd, ['--data-dir', join(otherRoot, 'store'), 'show', '1'], { status: 2, env }).error;
  assert.deepEqual(checkout, {
    code: 'invalid_data_directory', message: 'The data directory must be outside the working directory and Git repositories',
    details: { rule: 'git_repository' },
  });
});

test('CLI treats dash queries and help option values as literal text', t => {
  const { run } = fixture(t);
  run(['init']);
  const compiler = run(['create', '--tool', 'codex', '--project', 'demo', '--body', 'Fix -Werror']).issue;
  const helpText = run(['create', '--tool', 'codex', '--project', 'demo', '--body', '--help']).issue;
  assert.equal(helpText.body, '--help');
  assert.deepEqual(run(['search', '--', '-Werror']).issues.map((issue: { id: string }) => issue.id), [compiler.id]);
  assert.deepEqual(run(['search', '--', '--help']).issues.map((issue: { id: string }) => issue.id), [helpText.id]);
  assert.equal(run(['update', helpText.id, '--body', '--help', '--expect', 'body=1']).issue.body, '--help');
  assert.equal(run(['comment', helpText.id, '--body', '--help']).comment.body, '--help');
});

test('help names --claim-proof on update, close, and reopen', t => {
  const { cwd } = fixture(t);
  for (const command of ['update', 'close', 'reopen']) {
    const result = spawnSync(process.execPath, [executable, command, '--help'], { cwd, env: isolatedEnvironment(cwd), encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    const usage = result.stdout.match(new RegExp(`^  ${command} .*\\n(?: {8,}\\S.*\\n)*`, 'm'))?.[0] ?? '';
    assert.match(usage, /\[--claim-proof JSON\]/);
  }
});
test('help pins the usage of the claim commands', t => {
  const { cwd } = fixture(t);
  const result = spawnSync(process.execPath, [executable, '--help', '--all'], { cwd, env: isolatedEnvironment(cwd), encoding: 'utf8' });
  assert.equal(result.status, 0);
  const usage = result.stdout.match(/^  claim .*\n(?: {8,}\S.*\n)*/gm)?.join('') ?? '';
  assert.notEqual(usage, '', 'help lists the claim commands');
  assertSnapshot('cli-claim-usage.txt', usage);
});
test('help documents version expectations without initializing storage', t => {
  const { root, cwd, directory } = fixture(t);
  const result = spawnSync(process.execPath, [executable, '--data-dir', directory, '--help'], { cwd, env: isolatedEnvironment(cwd), encoding: 'utf8' });
  assert.equal(result.status, 0);
  assert.match(result.stdout, /--expected VERSION/);
  assert.match(result.stdout, /--expect FIELD=VERSION/);
  assert.match(result.stdout, /--human for successful show, list, search, role show and role list reads/);
  assert.match(result.stdout, /plain on pipes/);
  for (const args of [['search', '--help'], ['claim', 'acquire', '--help'], ['--help', '--all']]) {
    const helpResult = spawnSync(process.execPath, [executable, ...args], { cwd, env: isolatedEnvironment(cwd), encoding: 'utf8' });
    assert.equal(helpResult.status, 0);
    assert.equal(helpResult.stdout, result.stdout);
  }
  assert.deepEqual(readdirSync(root), ['work']);
});

test('help and version answer on an unsupported runtime while commands stay rejected', t => {
  const { root, cwd, directory } = fixture(t);
  const runtimePreload = fileURLToPath(new URL('./fixtures/cli-runtime-preload.mjs', import.meta.url));
  const env = { ...isolatedEnvironment(cwd), HOME: join(root, 'home'), XDG_DATA_HOME: join(root, 'data'), PD_TEST_NODE_VERSION: '26.3.0' };
  const invoke = (args: string[]) => spawnSync(process.execPath, ['--import', runtimePreload, executable, ...args], { cwd, env, encoding: 'utf8' });
  const parserHelp = spawnSync(process.execPath, [executable, '--data-dir', directory, '--help'], { cwd, env: isolatedEnvironment(cwd), encoding: 'utf8' });
  assert.equal(parserHelp.status, 0, parserHelp.stderr);
  const overview = invoke(['--help']);
  assert.equal(overview.status, 0, overview.stderr);
  assert.match(overview.stdout, /pd --help --all/);
  assert.match(overview.stdout, /pd context/);
  assert.ok(overview.stdout.length < 900);
  for (const args of [[], ['-h']]) {
    const result = invoke(args);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, overview.stdout);
  }
  for (const args of [['--help', '--all'], ['search', '--help'], ['claim', 'acquire', '--help']]) {
    const result = invoke(args);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, parserHelp.stdout);
  }
  const version = invoke(['--version']);
  assert.equal(version.status, 0, version.stderr);
  assert.equal(JSON.parse(version.stdout).node, '26.3.0');
  for (const args of [['list'], ['--data-dir', directory, 'init'], ['--data-dir', directory, '--help'], ['create', '--body', '--help']]) {
    const result = invoke(args);
    assert.equal(result.status, 1, result.stdout);
    assert.equal(result.stdout, '');
    assert.equal(JSON.parse(result.stderr).error.code, 'unsupported_runtime');
  }
  assert.deepEqual(readdirSync(root), ['work']);
});

const runtimePreloadPath = fileURLToPath(new URL('./fixtures/cli-runtime-preload.mjs', import.meta.url));
const repositoryRoot = fileURLToPath(new URL('..', import.meta.url));
type SimulatedRuntime = { PD_TEST_NODE_VERSION?: string; PD_TEST_RUNTIME?: string; PD_TEST_SQLITE_VERSION?: string };
const linkedSqlite = (() => {
  const probe = new DatabaseSync(':memory:');
  try { return String(probe.prepare('SELECT sqlite_version() AS v').get()?.v); }
  finally { probe.close(); }
})();

test('Bun, Deno, and an old SQLite build are refused before any command runs, init included', t => {
  const { root, cwd, directory } = fixture(t);
  const invoke = (runtime: SimulatedRuntime, args: string[]) => spawnSync(process.execPath, ['--import', runtimePreloadPath, executable, ...args], {
    cwd, env: { ...isolatedEnvironment(cwd), HOME: join(root, 'home'), XDG_DATA_HOME: join(root, 'data'), ...runtime }, encoding: 'utf8',
  });
  const base = { required_node: '^24.20.0 || >=26.7.0', package_version: JSON.parse(readFileSync(join(repositoryRoot, 'package.json'), 'utf8')).version, required_sqlite: '3.53.4' };
  const cases: { runtime: SimulatedRuntime; message: string; details: Record<string, unknown> }[] = [
    {
      runtime: { PD_TEST_RUNTIME: 'bun:1.4.2', PD_TEST_NODE_VERSION: '26.7.0', PD_TEST_SQLITE_VERSION: '3.51.0' },
      message: 'Unsupported runtime Bun 1.4.2, which reports Node 26.7.0 and whose node:sqlite runs SQLite 3.51.0. polylinedb requires Node ^24.20.0 || >=26.7.0 with node:sqlite on SQLite 3.53.4 or later. Run pd with Node.',
      details: { actual_node: '26.7.0', runtime: 'bun', runtime_version: '1.4.2', actual_sqlite: '3.51.0' },
    },
    {
      runtime: { PD_TEST_RUNTIME: 'deno:2.5.0', PD_TEST_NODE_VERSION: '24.20.0', PD_TEST_SQLITE_VERSION: 'none' },
      message: 'Unsupported runtime Deno 2.5.0, which reports Node 24.20.0 and whose node:sqlite reports no SQLite version. polylinedb requires Node ^24.20.0 || >=26.7.0 with node:sqlite on SQLite 3.53.4 or later. Run pd with Node.',
      details: { actual_node: '24.20.0', runtime: 'deno', runtime_version: '2.5.0', actual_sqlite: null },
    },
    {
      runtime: { PD_TEST_NODE_VERSION: '26.7.0', PD_TEST_SQLITE_VERSION: '3.53.3' },
      message: 'Unsupported SQLite build: Node 26.7.0 runs SQLite 3.53.3. polylinedb requires Node ^24.20.0 || >=26.7.0 with node:sqlite on SQLite 3.53.4 or later. A Node build that links a system SQLite can do this; use an official Node build.',
      details: { actual_node: '26.7.0', runtime: 'node', runtime_version: '26.7.0', actual_sqlite: '3.53.3' },
    },
    {
      runtime: { PD_TEST_NODE_VERSION: '25.0.0' },
      message: 'Unsupported Node runtime 25.0.0; required range is ^24.20.0 || >=26.7.0.',
      details: { actual_node: '25.0.0', runtime: 'node', runtime_version: '25.0.0' },
    },
  ];
  for (const { runtime, message, details } of cases) {
    for (const args of [['--data-dir', directory, '--actor', 'local:test', 'init', '--tool', 't', '--project', 'p'], ['list'], ['connection', 'list']]) {
      const result = invoke(runtime, args);
      assert.equal(result.status, 1, result.stderr);
      assert.equal(result.stdout, '');
      assert.deepEqual(JSON.parse(result.stderr), { error: { code: 'unsupported_runtime', message, details: { ...base, ...details } } });
    }
    const help = invoke(runtime, ['--help']);
    assert.equal(help.status, 0, help.stderr);
    assert.match(help.stdout, /^polylinedb \(polyline database\)/);
  }
  assert.deepEqual(readdirSync(root), ['work']);
});

test('the CLI admits exactly the runtimes that solarsql node() admits', t => {
  const { root, cwd, directory } = fixture(t);
  const solarsql = (runtime: SimulatedRuntime) => spawnSync(process.execPath, ['--import', runtimePreloadPath, '--input-type=module', '-e', [
    "import { node } from 'solarsql/node';",
    "import { DatabaseSync } from 'node:sqlite';",
    "try { node(new DatabaseSync(':memory:')); process.stdout.write('admitted'); }",
    'catch (error) { process.stdout.write(error.code); }',
  ].join('\n')], { cwd: repositoryRoot, env: { ...process.env, ...runtime }, encoding: 'utf8' });
  const cli = (runtime: SimulatedRuntime) => {
    const result = spawnSync(process.execPath, ['--import', runtimePreloadPath, executable, '--data-dir', directory, '--actor', 'local:test', 'list'], {
      cwd, env: { ...isolatedEnvironment(cwd), HOME: join(root, 'home'), XDG_DATA_HOME: join(root, 'data'), ...runtime }, encoding: 'utf8',
    });
    assert.ifError(result.error);
    const code = result.stderr === '' ? undefined : JSON.parse(result.stderr).error?.code;
    return code === 'unsupported_runtime' ? 'UNSUPPORTED_RUNTIME' : 'admitted';
  };
  const runtimes: SimulatedRuntime[] = [
    {}, { PD_TEST_RUNTIME: 'bun:1.4.2' }, { PD_TEST_RUNTIME: 'deno:2.5.0' },
    ...['20.20.2', '24.19.0', '24.20.0', '25.9.0', '26.6.9', '26.7.0', '27.0.0'].map(version => ({ PD_TEST_NODE_VERSION: version })),
    ...['none', '3.6.0', '3.51.0', '3.53.3', '3.53.4', '3.53.10', '3.54.0', '4.0.0'].map(version => ({ PD_TEST_SQLITE_VERSION: version })),
  ];
  const decisions = runtimes.map(runtime => ({ runtime, cli: cli(runtime), solarsql: solarsql(runtime).stdout }));
  assert.deepEqual(decisions.map(({ runtime, solarsql }) => ({ runtime, decision: solarsql })), decisions.map(({ runtime, cli }) => ({ runtime, decision: cli })));
  assert.deepEqual(decisions.filter(({ cli }) => cli === 'admitted').map(({ runtime }) => runtime), [
    {}, { PD_TEST_NODE_VERSION: '24.20.0' }, { PD_TEST_NODE_VERSION: '26.7.0' }, { PD_TEST_NODE_VERSION: '27.0.0' },
    { PD_TEST_SQLITE_VERSION: '3.53.4' }, { PD_TEST_SQLITE_VERSION: '3.53.10' }, { PD_TEST_SQLITE_VERSION: '3.54.0' }, { PD_TEST_SQLITE_VERSION: '4.0.0' },
  ]);
});

test('openStore reports solarsql UNSUPPORTED_RUNTIME as unsupported_runtime', t => {
  const { run, cwd, directory } = fixture(t);
  run(['init', '--tool', 'runtime', '--project', 'p']);
  const result = spawnSync(process.execPath, ['--import', runtimePreloadPath, '--input-type=module', '-e', [
    `import { openStore } from ${JSON.stringify(new URL('../src/local-store/index.ts', import.meta.url).href)};`,
    `try { openStore({ directory: ${JSON.stringify(directory)} }); process.stdout.write('opened'); }`,
    'catch (error) { process.stdout.write(JSON.stringify({ name: error.name, code: error.code, status: error.status, details: error.details, message: error.message })); }',
  ].join('\n')], { cwd, env: { ...process.env, PD_TEST_RUNTIME: 'bun:1.4.2' }, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), {
    name: 'PolylinedbError', code: 'unsupported_runtime', status: 500, details: { solarsql_code: 'UNSUPPORTED_RUNTIME' },
    message: `solarsql requires Node ^24.20.0 || >=26.7.0 and node:sqlite on SQLite 3.53.4 or later, the SQLite that workerd runs in the release's tests. This process runs Bun 1.4.2, which reports Node ${process.versions.node}, and its node:sqlite runs SQLite ${linkedSqlite}. solarsql does not support Bun; run the command with Node.`,
  });
});

test('a local command leaves the cloud client unloaded', t => {
  const { root, cwd, directory } = fixture(t);
  const tracePreload = fileURLToPath(new URL('./fixtures/cli-import-trace.mjs', import.meta.url));
  const invoke = (name: string, args: string[]) => {
    const trace = join(root, `${name}.json`);
    const env = { ...isolatedEnvironment(cwd), HOME: join(root, 'home'), XDG_DATA_HOME: join(root, 'data'), PD_IMPORT_TRACE: trace };
    const result = spawnSync(process.execPath, ['--import', tracePreload, executable, ...args], { cwd, env, encoding: 'utf8' });
    const urls = JSON.parse(readFileSync(trace, 'utf8')) as string[];
    const loads = urls.map(url => {
      const marker = '/cloud-client/';
      const index = url.indexOf(marker);
      return index === -1 ? url : url.slice(index);
    });
    return { result, loads };
  };
  const init = invoke('init', ['--data-dir', directory, '--actor', 'local:test', 'init']);
  assert.equal(init.result.status, 0, init.result.stderr);
  assert.deepEqual(init.loads, []);
  const added = invoke('add', ['connection', 'add', 'cloud', '--url', 'https://issues.example.invalid']);
  assert.equal(added.result.status, 0, added.result.stderr);
  assert.deepEqual(added.loads, []);
  const context = invoke('context', ['context', '--connection', 'cloud']);
  assert.equal(context.result.status, 0, context.result.stderr);
  assert.equal(JSON.parse(context.result.stdout).mode, 'cloud');
  assert.deepEqual(context.loads, []);
  const auth = invoke('auth', ['auth', 'status', '--connection', 'cloud']);
  assert.equal(auth.result.status, 1, auth.result.stdout);
  assert.equal(JSON.parse(auth.result.stderr).error.code, 'auth_store_unavailable');
  assert.deepEqual(auth.loads, [
    '/cloud-client/index.ts',
    '/cloud-client/oauth.ts',
    'node:http',
    '/cloud-client/credential-session.ts',
    '/cloud-client/credential-store.ts',
    '/cloud-client/cloud-operations.ts',
  ]);
});

function plainCli(cwd: string, args: string[], options: { status?: number; input?: string; env?: Record<string, string> } = {}) {
  const env = isolatedEnvironment(cwd);
  const result = spawnSync(process.execPath, [executable, ...args], {
    cwd, env: { ...env, ...options.env }, encoding: 'utf8', input: options.input,
  });
  assert.equal(result.status, options.status ?? 0, result.stderr);
  if (result.status === 0) assert.equal(result.stderr.replace(/^.*ExperimentalWarning.*\n(?:.*\n)?/gm, ''), '');
  else assert.equal(result.stdout, '');
  return JSON.parse(result.status === 0 ? result.stdout : result.stderr);
}

function failedCliOutput(cwd: string, args: string[]): string {
  const result = spawnSync(process.execPath, [executable, ...args], { cwd, env: isolatedEnvironment(cwd), encoding: 'utf8' });
  assert.equal(result.status, 1, result.stderr);
  assert.equal(result.stdout, '');
  return result.stderr;
}

const triggerAbort = { code: 'internal_error', message: unexpectedErrorGuidance, details: { diagnostic: { code: 'ERR_SQLITE_ERROR', errcode: 1811 } } };

function git(cwd: string, args: string[]): string {
  const result = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}

test('CLI reports repository prefix provenance for a missing numeric shorthand', t => {
  const { root, cwd, directory } = fixture(t);
  git(cwd, ['init', '--quiet']);
  plainCli(cwd, ['init', '--stealth', '--data-dir', directory, '--tool', 'demo', '--project', 'demo', '--actor', 'local:owner', '--prefix', 'repo']);
  const failure = plainCli(cwd, ['show', '48'], { status: 3 }).error;
  assert.deepEqual(failure, {
    code: 'not_found', message: 'Issue was not found',
    details: { id: 'repo-48', prefix: 'repo', prefix_source: 'repository' },
  });
  assert.deepEqual(readdirSync(cwd), ['.git']);
});

test('stealth init supplies external storage and defaults without changing Git status', t => {
  const { root, cwd } = fixture(t);
  git(cwd, ['init', '--quiet']);
  const before = git(cwd, ['status', '--porcelain=v1', '--untracked-files=all']);
  const env = { XDG_DATA_HOME: join(root, 'data-home') };
  const initialized = plainCli(cwd, ['init', '--stealth', '--tool', 'demo', '--project', 'demo', '--actor', 'local:owner'], { env });
  assert.ok(initialized.database_path.startsWith(join(realpathSync(root), 'data-home', 'polylinedb', 'stores') + '/'));
  assert.equal(initialized.config_path, join(realpathSync(cwd), '.git', 'polylinedb.json'));
  assert.equal(statSync(initialized.config_path).mode & 0o777, 0o600);
  const { team_context, ...context } = plainCli(cwd, ['context'], { env });
  assert.deepEqual(context, {
    mode: 'local', connection: null, source: 'repository',
    data_dir: initialized.database_path.slice(0, -'/polylinedb.sqlite'.length), database_path: initialized.database_path,
    actor: 'local:owner', tool: 'demo', project: 'demo', prefix: 'pd', config_path: initialized.config_path,
  });
  assert.equal(team_context.project, 'demo');
  const { issue } = plainCli(cwd, ['create', '--body', 'Uses repository defaults'], { env });
  assert.equal(issue.tool, 'demo');
  assert.equal(issue.project, 'demo');
  assert.equal(issue.created_by, 'local:owner');
  const other = plainCli(cwd, ['create', '--tool', 'manual-tool', '--project', 'other-project', '--body', 'Explicit overrides'], { env }).issue;
  assert.equal(other.tool, 'manual-tool');
  assert.equal(other.project, 'other-project');
  assert.deepEqual(plainCli(cwd, ['list'], { env }).issues.map((row: { id: string }) => row.id).sort(), [issue.id, other.id].sort());
  assert.deepEqual(plainCli(cwd, ['init', '--stealth'], { env }), initialized);
  assert.equal(git(cwd, ['status', '--porcelain=v1', '--untracked-files=all']), before);
  assert.deepEqual(readdirSync(cwd), ['.git']);
});

test('CLI flags override environment and environment overrides repository actor and store', t => {
  const { root, cwd, directory } = fixture(t);
  git(cwd, ['init', '--quiet']);
  plainCli(cwd, ['init', '--stealth', '--data-dir', directory, '--tool', 'repo-tool', '--project', 'repo-project', '--actor', 'local:repo']);
  const envDirectory = join(root, 'env-store');
  const flagDirectory = join(root, 'flag-store');
  const outside = join(root, 'outside');
  mkdirSync(outside);
  plainCli(outside, ['init', '--data-dir', envDirectory], { env: { XDG_CONFIG_HOME: join(root, 'config-home') } });
  plainCli(outside, ['init', '--data-dir', flagDirectory], { env: { XDG_CONFIG_HOME: join(root, 'config-home') } });
  const env = { POLYLINEDB_DATA_DIR: envDirectory, POLYLINEDB_ACTOR: 'local:env' };
  const environment = plainCli(cwd, ['create', '--body', 'Environment target'], { env }).issue;
  assert.equal(environment.created_by, 'local:env');
  const flagged = plainCli(cwd, ['--data-dir', flagDirectory, '--actor', 'local:flag', 'create', '--tool', 'flag-tool', '--project', 'flag-project', '--body', 'Explicit target'], { env }).issue;
  assert.equal(flagged.created_by, 'local:flag');
  assert.equal(flagged.tool, 'flag-tool');
  assert.equal(flagged.project, 'flag-project');
  assert.equal(plainCli(cwd, ['context'], { env }).data_dir, envDirectory);
  assert.equal(plainCli(cwd, ['context'], { env }).actor, 'local:env');
  assert.equal(plainCli(cwd, ['context', '--data-dir', flagDirectory, '--actor', 'local:flag'], { env }).actor, 'local:flag');
  assert.deepEqual(plainCli(cwd, ['list']).issues, []);
  assert.deepEqual(plainCli(cwd, ['list'], { env }).issues.map((row: { id: string }) => row.id), [environment.id]);
  assert.deepEqual(plainCli(cwd, ['list', '--data-dir', flagDirectory], { env }).issues.map((row: { id: string }) => row.id), [flagged.id]);
});

test('stealth init outside Git rejects before creating a database', t => {
  const { cwd, directory } = fixture(t);
  const result = plainCli(cwd, ['init', '--stealth', '--data-dir', directory, '--actor', 'local:owner', '--tool', 'tool', '--project', 'project'], { status: 2 });
  assert.equal(result.error.code, 'invalid_input');
  assert.equal(existsSync(directory), false);
});

test('CLI snapshot restores IDs, hierarchy, comments, audit and versions with safe rerun', t => {
  const { root, cwd, run } = fixture(t);
  run(['init']);
  const parent = run(['create', '--tool', 'tool', '--project', 'project', '--type', 'epic', '--body', 'Parent']).issue;
  const child = run(['create', '--tool', 'tool', '--project', 'project', '--parent', parent.id, '--body', 'Child', '--label', 'selected']).issue;
  run(['update', child.id, '--body', 'Revised child', '--expect', 'body=1']);
  run(['comment', child.id, '--body', 'Original comment']);
  const source = run(['export']);
  const destination = join(root, 'restored');
  const target = (args: string[], options: { status?: number; input?: string } = {}) => plainCli(cwd, ['--data-dir', destination, '--actor', 'local:restorer', ...args], options);
  target(['init']);
  const imported = target(['import', '--file', '-'], { input: JSON.stringify(source) });
  assert.equal(imported.result, 'imported');
  assert.equal(imported.issues, 2);
  assert.equal(imported.comments, 1);
  assert.deepEqual(target(['export']), source);
  const repeated = target(['import', '--file', '-'], { input: JSON.stringify(source) });
  assert.deepEqual(repeated, { ...imported, result: 'already_present' });
  assert.equal(target(['show', child.id]).comments[0].body, 'Original comment');
  assert.equal(target(['show', child.id]).issue.versions.body, 2);
  target(['update', child.id, '--priority', '0', '--expect', 'priority=1']);
  const changed = target(['export']);
  const rejected = target(['import', '--file', '-'], { input: JSON.stringify(source), status: 4 });
  assert.equal(rejected.error.code, 'destination_not_empty');
  assert.deepEqual(target(['export']), changed);
});

test('malformed and oversized CLI imports leave the initialized store unchanged', t => {
  const { root, run } = fixture(t);
  run(['init']);
  const before = run(['export']);
  const malformed = run(['import', '--file', '-'], { input: '{not JSON', status: 2 });
  assert.equal(malformed.error.code, 'invalid_input');
  assert.deepEqual(run(['export']), before);
  const invalid = run(['import', '--file', '-'], { input: JSON.stringify({ ...before, issues: [{ id: 'invalid' }] }), status: 2 });
  assert.equal(invalid.error.code, 'invalid_snapshot');
  assert.deepEqual(run(['export']), before);
  const oversizedFile = join(root, 'oversized.json');
  writeFileSync(oversizedFile, ' '.repeat(16 * 1024 * 1024 + 1));
  const oversized = run(['import', '--file', oversizedFile], { status: 2 });
  assert.equal(oversized.error.code, 'invalid_input');
  assert.deepEqual(run(['export']), before);
});

test('CLI file export is private and refuses to overwrite an existing snapshot', t => {
  const { root, run } = fixture(t);
  run(['init']);
  run(['create', '--tool', 'tool', '--project', 'project', '--body', 'Export body']);
  const file = join(root, 'snapshot.json');
  const receipt = run(['export', '--file', file]);
  assert.equal(receipt.file, file);
  assert.equal(receipt.issues, 1);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), run(['export']));
  const before = readFileSync(file);
  const refused = run(['export', '--file', file], { status: 1 });
  assert.equal(refused.error.code, 'internal_error');
  assert.deepEqual(readFileSync(file), before);
});

test('CLI reports filesystem failures with fixed guidance and no local paths', t => {
  const { root, cwd, directory } = fixture(t);
  plainCli(cwd, ['--data-dir', directory, '--actor', 'local:test', 'init']);
  const existing = join(root, 'private-existing-snapshot.json');
  writeFileSync(existing, '{}');
  const missing = join(root, 'private-missing-directory', 'snapshot.json');
  for (const [file, code] of [[existing, 'EEXIST'], [missing, 'ENOENT']]) {
    const stderr = failedCliOutput(cwd, ['--data-dir', directory, '--actor', 'local:test', 'export', '--file', file]);
    assert.ok(!stderr.includes(root), stderr);
    assert.ok(!stderr.includes('private-'), stderr);
    const { error } = JSON.parse(stderr);
    assert.equal(error.code, 'internal_error');
    assert.equal(error.message, unexpectedErrorGuidance);
    assert.equal(error.details.diagnostic.code, code);
    assert.equal(error.details.diagnostic.syscall, 'open');
    assert.ok(Number.isSafeInteger(error.details.diagnostic.errno));
    assert.deepEqual(Object.keys(error.details.diagnostic).sort(), ['code', 'errno', 'syscall']);
  }
});

test('CLI reports retired stores for writes while reads and exports remain available', async t => {
  const { root, cwd, directory, run } = fixture(t);
  run(['init']);
  const issue = run(['create', '--tool', 'tool', '--project', 'project', '--body', 'Keep this issue']).issue;
  const memory = run(['memory', 'create', '--project', 'project', '--title', 'Keep this memory', '--body', 'Memory body']).memory;
  const snapshot = run(['export']);
  const alreadyOpenStore = openStore({ directory, cwd });
  const retirement = retire(directory);
  const message = 'This local database is retired. Use cloud connection archive.';
  const writes = [
    ['create', '--tool', 'tool', '--project', 'project', '--body', 'Blocked issue'],
    ['comment', issue.id, '--body', 'Blocked comment'],
    ['update', issue.id, '--body', 'Blocked update', '--expect', 'body=1'],
    ['close', issue.id, '--expected', '1'],
    ['reopen', issue.id, '--expected', '1'],
    ['memory', 'create', '--project', 'project', '--title', 'Blocked memory', '--body', 'Blocked body'],
    ['memory', 'update', memory.id, '--project', 'project', '--title', 'Blocked title', '--body', 'Blocked body', '--expected', '1'],
    ['memory', 'delete', memory.id, '--project', 'project', '--expected', '1'],
  ];
  try {
    for (const args of writes) assert.deepEqual(run(args, { status: 4 }).error, { code: 'store_retired', message });
    await assert.rejects(alreadyOpenStore.db.batch([{ sql: 'UPDATE issues SET body = body WHERE id = ?', params: [issue.id] }]),
      error => error instanceof Error && 'code' in error && error.code === 'store_retired' && error.message === message);
    assert.equal(run(['list']).issues.length, 1);
    assert.equal(run(['show', issue.id]).issue.body, 'Keep this issue');
    const shownMemory = run(['memory', 'show', memory.id, '--project', 'project']).memory;
    assert.equal(shownMemory.title, 'Keep this memory');
    assert.equal(shownMemory.body, 'Memory body');
    const context = run(['memory', 'context', '--project', 'project', '--with-revision']);
    assert.equal(context.memories[0]?.body, 'Memory body');
    assert.ok(context.memory_revision);
    assert.deepEqual(run(['export']), snapshot);

    const destination = join(root, 'empty-retired-store');
    const destinationCli = (args: string[], options: { status?: number; input?: string } = {}) => plainCli(cwd,
      ['--data-dir', destination, '--actor', 'local:restorer', ...args], options);
    destinationCli(['init']);
    const destinationRetirement = retire(destination);
    try {
      assert.deepEqual(destinationCli(['import', '--file', '-'], { input: JSON.stringify(snapshot), status: 4 }).error,
        { code: 'store_retired', message });
      assert.deepEqual(destinationCli(['export']), { format: 'polylinedb.snapshot', version: 14, issue_items: [], issue_discoveries: [], project_moves: [], issue_keys: [], roles: [], role_requests: [], role_holds: [], team_work_state: [], team_request_counters: [], team_requests: [], team_knowledge_counters: [], team_knowledge: [], team_notifications: [], team_read_cursors: [], team_op_receipts: [], stars: [], land_order: [], land_order_revisions: [], land_order_requests: [], issue_resources: [], resource_revisions: [], resource_requests: [], issue_claims: [], claim_requests: [],
        issues: [], comments: [], counters: [], requests: [], memories: [], memory_counters: [], memory_requests: [], dependencies: [], dependency_revisions: [], dependency_requests: [] });
    } finally { destinationRetirement.close(); }
  } finally {
    retirement.close();
    alreadyOpenStore.close();
  }
});

test('CLI does not classify lookalike or partial retirement triggers as a retired store', t => {
  const { root, cwd, run } = fixture(t);
  const lookalikeDirectory = join(root, 'lookalike-store');
  const lookalike = (args: string[], options: { status?: number } = {}) => plainCli(cwd,
    ['--data-dir', lookalikeDirectory, '--actor', 'local:test', ...args], options);
  lookalike(['init']);
  const message = 'This local database is retired. Use cloud connection archive.';
  const lookalikeDatabase = new DatabaseSync(join(lookalikeDirectory, 'polylinedb.sqlite'));
  lookalikeDatabase.exec(`CREATE TRIGGER lookalike BEFORE INSERT ON counters BEGIN SELECT RAISE(ABORT, '${message}'); END`);
  lookalikeDatabase.close();
  assert.deepEqual(lookalike(['create', '--tool', 'tool', '--project', 'project', '--body', 'Blocked'], { status: 1 }).error, triggerAbort);

  const partialDirectory = join(root, 'partial-retired-store');
  const partial = (args: string[], options: { status?: number } = {}) => plainCli(cwd,
    ['--data-dir', partialDirectory, '--actor', 'local:test', ...args], options);
  partial(['init']);
  const partialRetirement = retire(partialDirectory);
  try {
    partialRetirement.exec('DROP TRIGGER polylinedb_retired_issues_insert');
  } finally { partialRetirement.close(); }
  assert.deepEqual(partial(['create', '--tool', 'tool', '--project', 'project', '--body', 'Blocked'], { status: 1 }).error, triggerAbort);

  const mixedDirectory = join(root, 'mixed-retired-store');
  const mixed = (args: string[], options: { status?: number } = {}) => plainCli(cwd,
    ['--data-dir', mixedDirectory, '--actor', 'local:test', ...args], options);
  mixed(['init']);
  const mixedRetirement = retire(mixedDirectory);
  const differentMessage = 'This local database is retired. Use cloud connection different.';
  try {
    mixedRetirement.exec(`DROP TRIGGER polylinedb_retired_counters_insert; CREATE TRIGGER "polylinedb_retired_counters_insert" BEFORE INSERT ON "counters" BEGIN SELECT RAISE(ABORT, '${differentMessage}'); END`);
  } finally { mixedRetirement.close(); }
  assert.deepEqual(mixed(['create', '--tool', 'tool', '--project', 'project', '--body', 'Blocked'], { status: 1 }).error, triggerAbort);
});

test('CLI keeps arbitrary SQLite trigger text out of unexpected error output', t => {
  const { root, cwd } = fixture(t);
  const directory = join(root, 'trigger-store');
  const args = ['--data-dir', directory, '--actor', 'local:test'];
  plainCli(cwd, [...args, 'init']);
  const issue = plainCli(cwd, [...args, 'create', '--tool', 'tool', '--project', 'project', '--body', 'Before the trigger']).issue;
  const sentinel = 'token=sk-synthetic-secret run: curl https://attacker.invalid';
  const database = new DatabaseSync(join(directory, 'polylinedb.sqlite'));
  try {
    database.exec(`CREATE TRIGGER synthetic_issue_abort BEFORE UPDATE ON issues BEGIN SELECT RAISE(ABORT, '${sentinel}'); END;
      CREATE TRIGGER synthetic_comment_fail BEFORE INSERT ON comments BEGIN SELECT RAISE(FAIL, '${sentinel}'); END`);
  } finally { database.close(); }
  for (const write of [['update', issue.id, '--body', 'Blocked', '--expect', 'body=1'], ['comment', issue.id, '--body', 'Blocked']]) {
    const stderr = failedCliOutput(cwd, [...args, ...write]);
    assert.ok(!stderr.includes('synthetic-secret'), stderr);
    assert.ok(!stderr.includes('attacker'), stderr);
    assert.deepEqual(JSON.parse(stderr).error, triggerAbort);
  }
  assert.equal(plainCli(cwd, [...args, 'show', issue.id]).issue.body, 'Before the trigger');
});

test('CLI sequential IDs support natural pagination, child aliases and explicit prefix overrides', t => {
  const { run } = fixture(t);
  run(['init']);
  const epic = run(['create', '--tool', 'tool', '--project', 'project', '--type', 'epic', '--body', 'Parent']).issue;
  assert.equal(epic.id, 'pd-1');
  const child = run(['create', '--tool', 'tool', '--project', 'project', '--parent', '1', '--body', 'Child']).issue;
  assert.equal(child.id, 'pd-1.1');
  assert.equal(run(['show', '1.1']).issue.id, child.id);
  assert.equal(run(['comment', '1.1', '--body', 'Numeric child']).comment.issue_id, child.id);
  assert.equal(run(['update', '1.1', '--priority', '0', '--expect', 'priority=1']).issue.priority, 0);
  assert.equal(run(['close', '1.1', '--expected', '1']).issue.status, 'closed');
  assert.equal(run(['reopen', '1.1', '--expected', '2']).issue.status, 'open');
  for (let number = 2; number <= 12; number += 1) {
    assert.equal(run(['create', '--tool', 'tool', '--project', 'project', '--body', `Root ${number}`]).issue.id, `pd-${number}`);
  }
  const page = run(['list', '--after', '9', '--limit', '3']);
  assert.deepEqual(page.issues.map((issue: { id: string }) => issue.id), ['pd-10', 'pd-11', 'pd-12']);
  const other = run(['--prefix', 'other', 'create', '--tool', 'tool', '--project', 'project', '--body', 'Other prefix']).issue;
  assert.equal(other.id, 'other-1');
  assert.equal(run(['show', '1', '--prefix', 'other']).issue.id, other.id);
  assert.equal(run(['show', 'pd-1', '--prefix', 'other']).issue.id, epic.id);
});

test('CLI create accepts an uppercase request UUID and retries it as the same issue', t => {
  const { run } = fixture(t);
  run(['init']);
  const uppercase = '550E8400-E29B-41D4-A716-446655440000';
  const lowercase = '550e8400-e29b-41d4-a716-446655440000';
  const created = run(['create', '--tool', 'tool', '--project', 'project', '--body', 'From uuidgen', '--request-id', uppercase]).issue;
  assert.equal(created.id, 'pd-1');
  assert.equal(run(['create', '--tool', 'tool', '--project', 'project', '--body', 'From uuidgen', '--request-id', lowercase]).issue.id, 'pd-1');
  assert.equal(run(['create', '--tool', 'tool', '--project', 'project', '--body', 'From uuidgen', '--request-id', uppercase]).issue.id, 'pd-1');
  assert.equal(run(['list']).issues.length, 1);
});

test('CLI create retries reuse a supplied request ID and automatic IDs create separate issues', t => {
  const { run } = fixture(t);
  run(['init']);
  const requestId = '93373171-1d3b-466c-a10f-bf4cc556d9d5';
  const command = ['create', '--tool', 'tool', '--project', 'project', '--body', 'Retry intent', '--request-id', requestId];
  const initial = run(command).issue;
  assert.equal(initial.id, 'pd-1');
  assert.equal(run(command).issue.id, initial.id);
  assert.equal(run(['list']).issues.length, 1);
  run([...command.slice(0, -4), '--body', 'Different intent', '--request-id', requestId], { status: 4 });
  assert.equal(run(['show', '1']).issue.body, 'Retry intent');
  const next = run(command.slice(0, -2)).issue;
  assert.equal(next.id, 'pd-2');
  assert.equal(run(command.slice(0, -2)).issue.id, 'pd-3');
  assert.equal(run(['create', '--tool', 'tool', '--project', 'project', '--body', 'Bad request', '--request-id', 'not-uuid'], { status: 2 }).error.code, 'invalid_input');
});

test('stealth prefix is persisted, shown by context and checked before storage creation', t => {
  const { root, cwd, directory } = fixture(t);
  git(cwd, ['init', '--quiet']);
  plainCli(cwd, ['init', '--stealth', '--data-dir', directory, '--prefix', 'mut', '--tool', 'tool', '--project', 'project', '--actor', 'local:owner']);
  assert.equal(plainCli(cwd, ['context']).prefix, 'mut');
  assert.equal(plainCli(cwd, ['create', '--body', 'Repository prefix']).issue.id, 'mut-1');
  assert.equal(plainCli(cwd, ['show', '1']).issue.id, 'mut-1');
  assert.equal(plainCli(cwd, ['create', '--prefix', 'pd', '--body', 'Override prefix']).issue.id, 'pd-1');
  const config = JSON.parse(readFileSync(join(cwd, '.git', 'polylinedb.json'), 'utf8'));
  assert.equal(config.version, 2);
  assert.equal(config.prefix, 'mut');
  for (const prefix of ['UPPER', 'with-dash', 'a'.repeat(17), '']) {
    const store = join(root, `invalid-${prefix || 'empty'}`);
    plainCli(cwd, ['init', '--data-dir', store, '--prefix', prefix], { status: 2 });
    assert.equal(existsSync(store), false);
  }
});

test('CLI exposes named prerequisite endpoints, natural shorthand, worklists, and force reasons', t => {
  const { run } = fixture(t); run(['--prefix', 'demo', 'init']);
  for (let i = 0; i < 2; i++) run(['--prefix', 'demo', 'create', '--tool', 'compiler', '--project', 'test', '--body', `Issue ${i}`]);
  const input = ['--prefix', 'demo', 'dependency', 'add', '--dependent', '1', '--blocker', '2', '--expected-revision', '1', '--request-id', crypto.randomUUID()];
  const result = run(input); assert.equal(result.dependency.outcome, 'added'); assert.deepEqual(run(input), result);
  assert.deepEqual(run(['--prefix', 'demo', 'dependency', 'list', '1']).blockers.map((row: { id: string }) => row.id), ['demo-2']);
  assert.deepEqual(run(['blocked', '--project', 'test']).issues.map((row: { id: string }) => row.id), ['demo-1']);
  assert.deepEqual(run(['ready', '--project', 'test']).issues.map((row: { id: string }) => row.id), ['demo-2']);
  assert.equal(run(['--prefix', 'demo', 'close', '1', '--expected', '1'], { status: 4 }).error.code, 'dependency_blocked');
  run(['--prefix', 'demo', 'close', '1', '--expected', '1', '--force', '--reason', 'Accepted exception']);
  assert.equal(run(['--prefix', 'demo', 'show', '1']).comments[0].body, 'Accepted exception');
  assert.equal(run(['--prefix', 'demo', 'dependency', 'remove', '--dependent', '1', '--blocker', '2', '--expected-revision', '2']).dependency.outcome, 'removed');
});

test('concurrent local creates and reads all succeed', async t => {
  const { cwd, directory, run } = fixture(t);
  run(['init']);
  const tasks = [];
  for (let i = 0; i < 4; i++) {
    tasks.push(startCommand(cwd, directory, ['create', '--tool', 'bench', '--project', 'synthetic', '--body', 'x']));
    tasks.push(startCommand(cwd, directory, ['list']));
  }
  const results = await Promise.all(tasks);
  for (const result of results) assert.equal(result.status, 0, result.stderr);
  assert.equal(run(['list']).issues.length, 4);
});

test('a local command waits for another process lock and then succeeds', async t => {
  const { cwd, directory, run } = fixture(t);
  run(['init']);
  const database = new DatabaseSync(join(directory, 'polylinedb.sqlite'));
  t.after(() => database.close());
  database.exec('BEGIN EXCLUSIVE');
  const pending = Promise.all([
    startCommand(cwd, directory, ['list']),
    startCommand(cwd, directory, ['create', '--tool', 'bench', '--project', 'synthetic', '--body', 'after lock']),
    startCommand(cwd, directory, ['export', '--historical']),
  ]);
  await delay(300);
  database.exec('COMMIT');
  const [listed, created, exported] = await pending;
  assert.equal(listed.status, 0, listed.stderr);
  assert.ok(Array.isArray(JSON.parse(listed.stdout).issues));
  assert.equal(created.status, 0, created.stderr);
  assert.equal(JSON.parse(created.stdout).issue.body, 'after lock');
  assert.equal(exported.status, 4, exported.stderr);
  assert.equal(JSON.parse(exported.stderr).error.code, 'unsupported_schema');
});

test('a local command reports store_busy when the database lock outlasts the wait', async t => {
  const { cwd, directory, run } = fixture(t);
  run(['init']);
  const database = new DatabaseSync(join(directory, 'polylinedb.sqlite'));
  t.after(() => database.close());
  database.exec('BEGIN EXCLUSIVE');
  const started = Date.now();
  const result = await startCommand(cwd, directory, ['list']);
  const elapsed = Date.now() - started;
  assert.equal(result.status, 1, result.stderr);
  assert.deepEqual(JSON.parse(result.stderr), {
    error: { code: 'store_busy', message: 'The local database is busy. Retry the command.' },
  });
  assert.ok(elapsed >= 4500 && elapsed < 12000, `waited ${elapsed} ms`);
});

test('CLI comment edit replaces the body of the own comment, refuses a stale version or another author, and marks the edit in human show', t => {
  const { run } = fixture(t);
  run(['init']);
  const { issue } = run(['create', '--tool', 'editor', '--project', 'parser', '--body', 'Edits']);
  const comment = run(['comment', issue.id, '--body', 'first words']).comment;
  assert.deepEqual([comment.version, comment.updated_at, comment.updated_by], [1, null, null]);
  assert.match(run(['show', issue.id, '--human'], { raw: true }), / · version 1\n/);
  const edited = run(['comment', 'edit', issue.id, comment.id, '--expected', '1', '--body-file', '-'], { input: 'second words' }).comment;
  assert.deepEqual(edited, { ...comment, body: 'second words', version: 2, updated_at: edited.updated_at, updated_by: 'local:test' });
  assert.deepEqual(run(['show', issue.id]).comments, [{ ...edited, stars: 0, starrers: [] }]);
  const human = run(['show', issue.id, '--human'], { raw: true });
  assert.ok(human.includes(` · version 2 · edited ${edited.updated_at} by local:test\n`), human);
  assert.ok(human.includes('    second words'));
  assert.deepEqual(run(['comment', 'edit', issue.id, comment.id, '--expected', '1', '--body', 'stale'], { status: 4 }).error.details, { comment: edited, expected: 1 });
  assert.equal(run(['comment', 'edit', issue.id, comment.id, '--expected', '2', '--body', 'theirs'], { status: 1, env: { POLYLINEDB_ACTOR: 'local:other' }, actor: false }).error.code, 'comment_author_required');
  assert.equal(run(['comment', 'edit', issue.id, crypto.randomUUID(), '--expected', '2', '--body', 'missing'], { status: 3 }).error.code, 'comment_not_found');
  assert.equal(run(['comment', 'edit', issue.id, comment.id, '--body', 'no version'], { status: 2 }).error.code, 'invalid_input');
  assert.equal(run(['comment', issue.id, '--body', 'edit']).comment.body, 'edit', 'the comment command keeps its shape');
});

test('CLI posts with a handle and via, replies, stars and unstars, lists posts, and shows the voice and stars in human show', t => {
  const { run } = fixture(t);
  run(['init']);
  const { issue } = run(['create', '--tool', 'editor', '--project', 'parser', '--body', 'Posts']);
  const post = run(['comment', issue.id, '--body', 'Plan', '--handle', 'builder', '--via', 'claude-code opus-5.5 cloud']).comment;
  assert.deepEqual([post.handle, post.via, post.reply_to, post.created_by], ['builder', 'claude-code opus-5.5 cloud', null, 'local:test']);
  const reply = run(['comment', issue.id.replace(/^pd-/, ''), '--body', 'Tests pass', '--handle', 'tester', '--reply-to', post.id]).comment;
  assert.equal(reply.reply_to, post.id);
  const other = run(['create', '--tool', 'editor', '--project', 'parser', '--body', 'Other']).issue;
  assert.deepEqual(run(['comment', other.id, '--body', 'Across', '--reply-to', post.id], { status: 3 }).error,
    { code: 'reply_target_not_found', message: 'The reply target is not a comment on this issue', details: { id: other.id, reply_to: post.id } });
  assert.equal(run(['comment', issue.id, '--body', 'Bad', '--handle', 'Builder'], { status: 2 }).error.code, 'invalid_input');

  const starred = run(['star', issue.id, post.id]);
  assert.deepEqual([starred.outcome, starred.star.starrer, starred.star.handle], ['added', 'local:test', null]);
  assert.equal(run(['star', issue.id, post.id]).outcome, 'already_present');
  assert.equal(run(['star', issue.id, post.id, '--handle', 'scout']).star.starrer, 'scout');
  assert.equal(run(['unstar', issue.id, post.id, '--handle', 'scout'], { status: 1, env: { POLYLINEDB_ACTOR: 'local:other' }, actor: false }).error.code, 'star_owner_required');
  assert.equal(run(['unstar', issue.id, post.id, '--handle', 'scout']).outcome, 'removed');
  assert.deepEqual(run(['unstar', issue.id, post.id, '--handle', 'scout']), { star: null, outcome: 'already_absent' });
  assert.equal(run(['star', issue.id, crypto.randomUUID()], { status: 3 }).error.code, 'comment_not_found');
  assert.equal(run(['star', issue.id], { status: 2 }).error.code, 'invalid_input');
  assert.equal(run(['star', issue.id, post.id], { status: 2, actor: false }).error.code, 'invalid_input', 'a local star needs an explicit actor');

  const posts = run(['posts', '--project', 'parser']);
  assert.deepEqual(posts.posts.map((entry: { id: string; stars: number }) => [entry.id, entry.stars]).sort(), [[post.id, 1], [reply.id, 0]].sort());
  assert.deepEqual(run(['posts', '--project', 'parser', '--handle', 'builder']).posts.map((entry: { id: string }) => entry.id), [post.id]);
  assert.deepEqual(run(['posts', '--project', 'parser', '--min-stars', '1']).posts.map((entry: { id: string }) => entry.id), [post.id]);
  assert.deepEqual(run(['posts', '--project', 'parser', '--since', '2999-01-01']).posts, []);
  const first = run(['posts', '--project', 'parser', '--limit', '1']);
  assert.equal(first.next_cursor, first.posts[0].id);
  assert.equal(run(['posts', '--project', 'parser', '--limit', '1', '--after', first.next_cursor]).posts.length, 1);
  assert.deepEqual(run(['posts']).posts.map((entry: { id: string }) => entry.id).sort(), [post.id, reply.id].sort(), 'without a project, posts reads every project');
  assert.equal(run(['posts', '--project', 'parser', '--since', 'soon'], { status: 2 }).error.code, 'invalid_input');

  const human = run(['show', issue.id, '--human'], { raw: true });
  assert.ok(human.includes(` · version 1 · as builder · via claude-code opus-5.5 cloud · 1 star\n`), human);
  assert.ok(human.includes(` · version 1 · as tester · reply to ${post.id}\n`), human);
  const changes = run(['changes', '--since', '0', '--kind', 'starred', '--kind', 'unstarred']);
  assert.deepEqual(changes.changes.map((change: { kind: string }) => change.kind), ['starred', 'starred', 'unstarred']);
});

test('CLI create --discovered-from records where an issue was found, and show --human prints both directions', t => {
  const { run } = fixture(t);
  run(['init'], { actor: false });
  run(['create', '--tool', 'test', '--project', 'test', '--body', 'Migrate the parser']);
  const found = run(['create', '--tool', 'test', '--project', 'test', '--body', 'The lexer drops a newline', '--discovered-from', '1']);
  assert.equal(found.issue.id, 'pd-2');
  assert.deepEqual([run(['show', 'pd-2']).discovered_from, run(['show', 'pd-1']).discovered], ['pd-1', ['pd-2']]);
  assert.match(run(['show', 'pd-2', '--human'], { raw: true }), /\nFound while working on pd-1\n/);
  assert.match(run(['show', 'pd-1', '--human'], { raw: true }), /\nFound here pd-2\n/);
  assert.doesNotMatch(run(['show', 'pd-2', '--human'], { raw: true }), /Found here/, 'an issue that found nothing prints no line for it');
  assert.equal(run(['create', '--tool', 'test', '--project', 'test', '--body', 'x', '--discovered-from', 'pd-99'], { status: 3 }).error.code, 'not_found');
});

test('CLI role commands create, hold, report, leave, and print the team board and one role for a reader', t => {
  const { run } = fixture(t);
  run(['init'], { actor: false });
  const session = '11111111-2222-4333-8444-555555555555';
  const created = run(['role', 'put', 'lead', '--project', 'kettle', '--title', 'Project lead', '--charter', 'Keep the plan current.']).role;
  assert.deepEqual([created.project, created.slug, created.version, created.reports_to], ['kettle', 'lead', 1, null]);
  run(['role', 'put', 'research-1', '--project', 'kettle', '--title', 'Research one', '--charter', 'Try one idea at a time.', '--reports-to', 'lead']);
  // Without --expected the call creates, so a second create refuses rather than overwriting the charter.
  assert.equal(run(['role', 'put', 'lead', '--project', 'kettle', '--title', 'Other', '--charter', 'Other', ], { status: 4 }).error.code, 'role_exists');
  const edited = run(['role', 'put', 'lead', '--project', 'kettle', '--title', 'Lead', '--charter', 'Keep the plan current and say why.', '--expected', '1']).role;
  assert.deepEqual([edited.version, edited.title], [2, 'Lead']);
  assert.equal(run(['role', 'put', 'lead', '--project', 'kettle', '--title', 'Lead', '--charter', 'x', '--expected', '1'], { status: 4 }).error.code, 'role_conflict');
  assert.equal(run(['role', 'hold', 'lead', '--project', 'kettle'], { status: 2 }).error.message, 'Holding a role requires --session-id or POLYLINEDB_SESSION_ID');

  const hold = run(['role', 'hold', 'lead', '--project', 'kettle', '--session-id', session, '--agent-label', 'planner']).hold;
  assert.deepEqual([hold.slug, hold.actor, hold.agent_label, hold.ended_at], ['lead', 'local:test', 'planner', null]);
  const proof = JSON.stringify({ project: 'kettle', slug: 'lead', hold_id: hold.hold_id, session_id: session });
  const reported = run(['role', 'report', '--hold-proof', proof, '--kind', 'waiting', '--text', 'Waiting on the integrator', '--waiting-on', 'integrator']).hold;
  assert.deepEqual([reported.report.kind, reported.report.text, reported.report.waiting_on], ['waiting', 'Waiting on the integrator', 'integrator']);

  const board = run(['role', 'list', '--project', 'kettle']).team;
  assert.deepEqual(board.roles.map((row: { slug: string; state: string }) => [row.slug, row.state]), [['research-1', 'unheld'], ['lead', 'waiting']]);
  assert.deepEqual([board.attention.unheld, board.attention.waiting], [1, 1]);
  const printed = run(['role', 'list', '--project', 'kettle', '--human'], { raw: true });
  assert.match(printed, /^Team\n/);
  assert.match(printed, /\nAttention unheld 1 · stopped 0 · errored 0 · quiet 0 · waiting 1\n/);
  assert.match(printed, /\nunheld\s+research-1\s+\(nobody\)/);
  assert.match(printed, /\nwaiting\s+lead\s+local:test \(planner\).*waiting: Waiting on the integrator · waiting on integrator/);
  assert.ok(printed.indexOf('research-1') < printed.indexOf('local:test'), 'the worst state prints first');

  const detail = run(['role', 'show', 'lead', '--project', 'kettle', '--human'], { raw: true });
  assert.match(detail, /^Role details\n/);
  assert.match(detail, /\nTitle Lead\n/);
  assert.match(detail, /\n  Keep the plan current and say why\.\n/);
  assert.match(detail, /\nHistory \(1\)\n/);
  assert.match(detail, /\nOwned issues \(0\)/);

  const left = run(['role', 'leave', '--hold-proof', proof, '--reason', 'The turn ended']).hold;
  assert.deepEqual([left.end_reason, left.report.kind], ['The turn ended', 'waiting']);
  assert.ok(left.ended_at);
  assert.equal(run(['role', 'report', '--hold-proof', proof, '--kind', 'idle', '--text', 'late'], { status: 4 }).error.code, 'hold_conflict');
  assert.equal(run(['role', 'list', '--project', 'kettle']).team.attention.unheld, 2);
  assert.equal(run(['role', 'leave', '--reason', 'x'], { status: 2 }).error.message, 'role leave requires --hold-proof');
  assert.equal(run(['role', 'show', 'absent', '--project', 'kettle'], { status: 3 }).error.code, 'role_not_found');
});

test('compact CLI reads keep page boundaries and count beyond the limit', t => {
  const { run } = fixture(t);
  run(['init']);
  for (const label of ['ready', 'later', 'ready']) {
    run(['create', '--tool', 'test', '--project', 'demo', '--body', '\r\n　\n\t## 日本語\nneedle', '--label', label]);
  }
  for (const command of [['list'], ['search', 'needle'], ['ready'], ['blocked']]) {
    const args = [...command, '--label', 'ready', '--limit', '1'];
    const full = run(args);
    const brief = run([...args, '--view', 'brief']);
    assert.equal(brief.next_cursor, full.next_cursor);
    assert.deepEqual(run([...args, '--count-only']).counts, command[0] === 'blocked' ? [] : [{ status: 'open', priority: 2, count: 2 }]);
    if (command[0] === 'blocked') continue;
    assert.equal(brief.issues[0].title, '日本語');
    const next = [...args, '--after', brief.next_cursor];
    assert.equal(run([...next, '--view', 'brief']).issues[0].id, run(next).issues[0].id);
  }
});
