/** The owner's own tasks: who may change one, where one shows, and what My tasks says after each press. */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, type TestContext } from 'node:test';
import { initializeStore, openStore } from '../src/local-store/index.ts';
import { executeOperation, executeScreenOperation, myTaskIssues, storeName, operationAccess, operationSchemas, parseOperation, PolylinedbError, type Operation } from '../src/records/index.ts';
import { serveUi, uiTarget, type UiCaller } from '../src/service/ui/index.ts';

const agent = { id: 'agent:one', kind: 'agent' } as const;
const person = { id: 'local:person', kind: 'human' } as const;

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'polylinedb-my-tasks-'));
  initializeStore({ directory: root });
  const store = openStore({ directory: root });
  t.after(() => { store.close(); rmSync(root, { recursive: true, force: true }); });
  const run = (input: Record<string, unknown>, by: typeof agent | typeof person = agent) => executeOperation(store.db, parseOperation(input), by) as Promise<any>;
  const add = async (title: string, more: Record<string, unknown> = {}) => (await run({ op: 'my_task_add', title, added_by: 'claude-pd', request_id: randomUUID(), ...more })).task;
  const ui = async (path: string, form?: Record<string, string>, actor: typeof agent | typeof person = person) => {
    const url = new URL(path, 'http://127.0.0.1:7330');
    const method = form === undefined ? 'GET' : 'POST';
    const target = uiTarget(url, method);
    assert.ok(target?.kind === 'ui' || target?.kind === 'write', path);
    const caller: UiCaller = { actor, role: actor.kind === 'agent' ? 'agent' : 'human', dispatch: 'hidden' };
    const response = await serveUi(new Request(url, { method, ...(form === undefined ? {} : { body: new URLSearchParams(form) }) }), target,
      { db: store.db, labels: new Map(), caller, dispatch: async () => ({ kind: 'unavailable' }) });
    return { status: response.status, location: response.headers.get('location'), policy: response.headers.get('content-security-policy') ?? '', html: await response.text() };
  };
  return { root, db: store.db, run, add, ui };
}
const refused = (code: string) => (error: unknown) => error instanceof PolylinedbError && error.code === code;

test('an agent adds and lists the tasks, and the answer names the store and who added each', async t => {
  const { run, add } = fixture(t);
  const request_id = randomUUID();
  const input = { op: 'my_task_add', title: '家賃を払う', due: '2027-01-31', note: '口座を変えた', added_by: 'claude-pd', request_id };
  const first = await run(input);
  assert.deepEqual(first, { saved_to: 'local', task: { id: 'my-1', title: '家賃を払う', note: '口座を変えた', due: '2027-01-31', priority: 2, added_by: 'claude-pd', status: 'open', done_at: null } });
  assert.deepEqual(await run(input), first, 'a repeated request adds nothing');
  await add('あとで');
  await add('先に', { due: '2027-01-05' });
  assert.deepEqual((await run({ op: 'my_task_list' })).tasks.map((task: any) => task.title), ['先に', '家賃を払う', 'あとで']);
  for (const wrong of [{ due: '2027-02-30' }, { title: 'a\nb' }, { title: ' ' }, { added_by: undefined }, { title: 'あ'.repeat(201) }]) {
    assert.throws(() => parseOperation({ ...input, ...wrong }), refused('invalid_input'), JSON.stringify(wrong));
  }
});

test('no client but a page changes a task, and every write that names an issue is covered', async t => {
  const { db, run, add } = fixture(t);
  const { id } = await add('自分のこと');
  const other = (await run({ op: 'create', tool: 'demo', project: 'web', body: 'Work', prefix: 'pd', request_id: randomUUID() })).issue.id;
  // These only point at an issue, or name something else.
  const points = new Set(['blocker_id', 'discovered_from', 'request_id', 'session_id', 'comment_id', 'external_id', 'retract_knowledge_id']);
  let covered = 0;
  for (const [op, schema] of Object.entries(operationSchemas)) {
    if (operationAccess(op as Operation['op']) !== 'write' || op.startsWith('memory_')) continue;
    for (const name of Object.keys((schema as { properties: object }).properties)) {
      if (points.has(name) || !(/(^|_)id$/.test(name) || ['parent', 'target', 'work'].includes(name))) continue;
      covered += 1;
      const operation = { op, changes: [], [name]: id } as unknown as Operation;
      for (const by of [agent, person]) await assert.rejects(executeOperation(db, operation, by), refused('owner_task'), `${op} ${name}`);
    }
  }
  assert.ok(covered >= 20, String(covered));
  assert.equal((await run({ op: 'show', id })).issue.versions.status, 1);

  const label = { op: 'update', id: other, changes: [{ field: 'labels', value: ['my-task'], expected: 1 }] };
  await assert.rejects(run(label, person), refused('invalid_input'));
  await assert.rejects(run({ op: 'create', tool: 'demo', project: 'web', body: 'x', labels: ['my-task'], prefix: 'pd', request_id: randomUUID() }, person), refused('invalid_input'));
  await assert.rejects(run({ op: 'project_rename', from: 'personal', to: 'web' }, person), refused('invalid_input'));
  const found = await run({ op: 'create', tool: 'demo', project: 'web', body: 'Found on the way', discovered_from: id, prefix: 'pd', request_id: randomUUID() });
  assert.equal(found.issue.project, 'web');
});

test('a task shows in no list of work', async t => {
  const { run, add, ui } = fixture(t);
  await add('ひみつの用事');
  await run({ op: 'create', tool: 'demo', project: 'web', body: 'Work', prefix: 'pd', request_id: randomUUID() });
  for (const input of [{ op: 'list' }, { op: 'list', project: 'personal' }, { op: 'list', tool: 'my' }, { op: 'list', status: 'open' }, { op: 'list', tool: 'my', project: 'personal' }, { op: 'search', query: 'ひみつ' }, { op: 'dependency_worklist', state: 'ready' }, { op: 'dependency_worklist', state: 'ready', project: 'personal' }]) {
    const { issues } = await run(input, person);
    assert.ok(issues.every((issue: any) => issue.project === 'web'), JSON.stringify(input));
  }
  assert.deepEqual((await run({ op: 'projects' })).projects.map((row: any) => row.project), ['web']);
  assert.equal((await run({ op: 'list', label: 'my-task' })).issues.length, 1, 'the label asks for them by name');
  for (const path of ['/ui', '/ui/projects', '/ui/projects/personal', '/ui/activity', '/ui/agents', '/ui/stuck', '/ui/new']) assert.doesNotMatch((await ui(path)).html, /ひみつの用事/, path);
});

test('My tasks adds, finishes, brings back and edits, and the count stands in the menu', async t => {
  const { run, ui } = fixture(t);
  const day = (offset: number) => new Date(Date.now() + 9 * 3600_000 + offset * 86_400_000).toISOString().slice(0, 10);
  assert.match((await ui('/ui/my')).html, /いまあるタスクはありません/);
  assert.equal((await ui('/ui/my/add', { title: '<b>牛乳</b>', due: '' })).location, '/ui/my?added=my-1');
  for (const [title, offset] of [['遅れ', -1], ['本日', 0], ['先の話', 1]] as [string, number][]) await ui('/ui/my/add', { title, due: day(offset) });
  const page = await ui('/ui/my?added=my-1');
  assert.match(page.html, /「&lt;b&gt;牛乳&lt;\/b&gt;」を追加しました/);
  assert.match(page.html, /期限切れ <small>1.*遅れ.*今日 <small>1.*本日.*これから <small>1.*先の話.*期限なし <small>1.*牛乳/s);
  assert.doesNotMatch(page.html, /<b>牛乳/);
  assert.match((await ui('/ui/projects')).html, /href="\/ui\/my" aria-label="My tasks, 4"/);

  assert.equal((await ui('/ui/my/my-1/done', {})).location, '/ui/my?finished=my-1');
  assert.equal((await ui('/ui/my/my-1/done', {})).status, 303, 'a second press changes nothing');
  assert.match((await ui('/ui/my?finished=my-1')).html, /完了にしました.*my-1\/undo.*取り消す/s);
  assert.equal((await run({ op: 'my_task_list', status: 'done' })).tasks.length, 1);
  await ui('/ui/my/my-1/undo', {});
  assert.equal((await run({ op: 'my_task_list' })).tasks.length, 4);

  const versions = { 'v.body': '1', 'v.labels': '1', 'v.priority': '1' };
  const edit = { title: '牛乳とパン', note: '2本\r\n低脂肪', due: day(0), priority: '1', ...versions };
  assert.equal((await ui('/ui/my/my-1/edit', edit)).location, '/ui/my?saved=my-1');
  const { task } = { task: (await run({ op: 'my_task_list' })).tasks.find((row: any) => row.id === 'my-1') };
  assert.deepEqual([task.title, task.note, task.due, task.priority, task.added_by], ['牛乳とパン', '2本\n低脂肪', day(0), 1, null]);
  const stale = await ui('/ui/my/my-1/edit', { ...edit, title: '別の端末から' });
  assert.deepEqual([stale.status, /別の画面で先に変わっていました/.test(stale.html)], [409, true]);
  assert.match((await ui('/ui/i/my-1')).html, /<details open><summary><span class="task-title">牛乳とパン/, 'a link to the id opens the task here');

  for (const form of [{ title: '' }, { title: 'x', due: '2027-13-01' }, { title: 'a\nb' }] as Record<string, string>[]) assert.equal((await ui('/ui/my/add', form)).status, 400);
  assert.equal((await ui('/ui/my/add', { title: 'エージェントから' }, agent)).status, 403);
  assert.equal((await ui('/ui/my/my-1/done', {}, agent)).status, 403);
  assert.equal((await ui('/ui/my/pd-9/done', {})).status, 404);
  assert.doesNotMatch((await ui('/ui/my', undefined, agent)).html, /<form|quick-add"/);
  const work = (await run({ op: 'create', tool: 'demo', project: 'web', body: 'Work', prefix: 'pd', request_id: randomUUID() })).issue.id;
  assert.equal((await ui(`/ui/my/${work}/done`, {})).status, 404, 'an issue is no task of this page');
});

test('a page gives a task to the agents of a project, and no other write does', async t => {
  const { db, run, add, ui } = fixture(t);
  await run({ op: 'create', tool: 'demo', project: 'web', body: 'Work', prefix: 'pd', request_id: randomUUID() });
  const { id } = await add('調べもの', { due: '2030-01-31', note: '安いほう' });
  const page = await ui(`/ui/my/${id}/give`);
  assert.match(page.html, /<option>web<\/option>/);
  assert.doesNotMatch(page.html, /personal/);
  assert.equal((await ui(`/ui/my/${id}/give`, { project: 'web' }, agent)).status, 403);
  assert.doesNotMatch((await ui(`/ui/my/${id}/give`, undefined, agent)).html, /調べもの/);
  for (const project of ['', 'personal', 'nowhere']) assert.equal((await ui(`/ui/my/${id}/give`, { project })).status, 400, project);
  const relabel = [{ field: 'labels', value: [], expected: 1 }];
  for (const changes of [relabel, [...relabel, { field: 'project', value: 'personal', expected: 1 }]]) {
    await assert.rejects(executeScreenOperation(db, parseOperation({ op: 'update', id, changes }), person), refused('invalid_input'));
  }
  await assert.rejects(run({ op: 'update', id, changes: [...relabel, { field: 'project', value: 'web', expected: 1 }] }, person), refused('owner_task'));

  assert.equal((await ui(`/ui/my/${id}/give`, { project: 'web' })).location, `/ui/i/${id}`);
  const { issue, claim: unclaimed } = await run({ op: 'show', id });
  assert.deepEqual([issue.project, issue.tool, issue.labels, issue.body], ['web', 'demo', ['due:2030-01-31', 'ready'], '調べもの\n\n安いほう']);
  assert.equal((await run({ op: 'my_task_list' })).tasks.length, 0);
  assert.equal((await run({ op: 'list', project: 'web' })).issues.length, 2);
  const ready = await run({ op: 'dependency_worklist', state: 'ready', tool: 'demo', project: 'web' });
  assert.deepEqual(ready.issues.map((entry: { id: string }) => entry.id), [id], 'an agent finds it among the ready work');
  const { claim_receipt: claim } = await run({ op: 'claim_acquire', issue_id: id, incarnation: unclaimed.store_incarnation, session_id: randomUUID(), request_id: randomUUID(), ttl: 300 });
  assert.equal(claim.issue_id, id, 'an agent may claim it from now on');
  assert.equal((await ui(`/ui/my/${id}/give`, { project: 'web' })).status, 404);
});

test('My tasks lists what agents wait for apart from the count, and a page says which store it is', async t => {
  const { run, add, ui } = fixture(t);
  await add('自分のこと');
  const { issue } = await run({ op: 'create', tool: 'demo', project: 'web', body: '公開してよいか', prefix: 'pd', request_id: randomUUID() });
  await run({ op: 'item_add', id: issue.id, kind: 'ask', text: '出してよいですか', request_id: randomUUID() }, person);
  const { html } = await ui('/ui/my');
  assert.match(html, /エージェントがあなたを待っています <small>1.*公開してよいか/s);
  assert.match(html, /aria-label="My tasks, 1"/);
  assert.match(html, /<header class="top local">.*<em class="store">local<\/em>/s);
  assert.equal(storeName('pd1.example.workers.dev'), 'pd1');
  for (const host of ['localhost', '127.0.0.1', '[::1]']) assert.equal(storeName(host), 'local');
});

// A local store may hold work that must stay on the machine.
test('a page of a local store names no address outside itself', async t => {
  const { add, ui } = fixture(t);
  await add('社内の件');
  for (const path of ['/ui', '/ui/my', '/ui/projects', '/ui/activity', '/ui/new', '/ui/posts']) {
    const { html, policy } = await ui(path);
    assert.match(policy, /default-src 'none'.*connect-src 'self'.*img-src data:;.*form-action 'self'/, path);
    const outside = [...html.matchAll(/(?:https?:)?\/\/[a-z0-9.-]+\.[a-z]{2,}[^"'\s)<]*/gi)].map(match => match[0]).filter(address => !/^http:\/\/www\.w3\.org\//.test(address));
    assert.deepEqual(outside, [], path);
  }
});

test('pd my adds and lists', async t => {
  const { root } = fixture(t);
  const work = mkdtempSync(join(tmpdir(), 'polylinedb-my-work-'));
  t.after(() => rmSync(work, { recursive: true, force: true }));
  const env: NodeJS.ProcessEnv = { ...process.env, XDG_CONFIG_HOME: join(root, 'config') };
  for (const name of ['POLYLINEDB_ACTOR', 'POLYLINEDB_ACTOR_KIND', 'POLYLINEDB_DATA_DIR', 'POLYLINEDB_CONNECTION', 'POLYLINEDB_SESSION_ID']) delete env[name];
  const pd = (...args: string[]) => {
    const result = spawnSync(process.execPath, [fileURLToPath(new URL('../src/cli.ts', import.meta.url)), '--data-dir', root, '--actor', 'local:person', ...args], { cwd: work, env, encoding: 'utf8' });
    return { status: result.status, out: result.stdout === '' ? null : JSON.parse(result.stdout), error: result.stderr };
  };
  const made = pd('my', 'add', '電話する', '--due', '2027-01-10', '--priority', '1', '--note', '午前', '--by', 'claude');
  assert.equal(made.error, '');
  assert.deepEqual([made.out.saved_to, made.out.task.added_by, made.out.task.priority, made.out.task.note], ['local', 'claude', 1, '午前']);
  assert.equal(pd('my', 'list').out.tasks.length, 1);
  assert.equal(pd('my', 'list', '--done').out.tasks.length, 0);
  assert.match(pd('close', 'my-1', '--expected', '1').error, /owner_task/);
});

test('a list that is cut keeps the tasks due first, whenever they were added', async t => {
  const { db, run, add } = fixture(t);
  for (const [title, more] of [['日付なし', {}], ['来月', { due: '2030-02-01' }], ['急ぎ', { due: '2030-01-01', priority: 1 }], ['同じ日', { due: '2030-01-01' }]] as const) await add(title, more);
  assert.deepEqual((await run({ op: 'my_task_list' })).tasks.map((task: { title: string }) => task.title), ['急ぎ', '同じ日', '来月', '日付なし']);
  const cut = await myTaskIssues(db, 'open', 2);
  assert.deepEqual([cut.issues.map(issue => issue.body), cut.more], [['急ぎ', '同じ日'], true]);
});
