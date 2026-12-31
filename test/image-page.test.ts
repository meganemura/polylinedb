import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { node } from 'solarsql/node';
import { SCHEMA_SQL, type SqlExecutor } from '../src/records/persistence/persistence.ts';
import { executeOperation, parseOperation } from '../src/records/index.ts';
import { serveUi, uiTarget, type UiHost } from '../src/service/ui/index.ts';

test('issue images use authenticated URLs, link to comments and participate in revalidation', async t => {
  const database = new DatabaseSync(':memory:');
  t.after(() => database.close());
  database.exec(SCHEMA_SQL);
  const db: SqlExecutor = { reads: node(database), async batch(statements) {
    return statements.map(({ sql, params }) => ({ rows: database.prepare(sql).all(...params) }));
  } };
  const host: UiHost = {
    db, labels: new Map(), dispatch: async () => assert.fail(),
    caller: { actor: { id: 'access:owner', kind: 'human' }, role: 'human', dispatch: 'hidden' },
  };
  const run = (value: object) => executeOperation(db, parseOperation(value), host.caller.actor);
  const created = await run({ op: 'create', request_id: crypto.randomUUID(), prefix: 'im', tool: 'test', project: 'images', body: 'Review' });
  assert.ok('issue' in created && created.issue);
  const id = created.issue.id;
  await run({ op: 'comment', id, body: 'See attachment' });
  const shown = await executeOperation(db, parseOperation({ op: 'show', id }), host.caller.actor);
  assert.ok('comments' in shown && shown.comments[0]);
  const comment_id = shown.comments[0].id;
  t.mock.method(Date, 'now', () => Date.parse('2026-01-01T00:00:00Z'));
  const get = (tag = '', path = '/ui/i/' + id) => {
    const url = new URL(path, 'https://example.test');
    const target = uiTarget(url, 'GET');
    assert.ok(target?.kind === 'ui');
    return serveUi(new Request(url, { headers: { 'if-none-match': tag } }), target, host);
  };
  const plain = await get();
  assert.doesNotMatch(await plain.text(), /<img /);
  const image = { id: crypto.randomUUID(), mime: 'image/png', size: 312, comment_id };
  host.issueImages = async key => {
    assert.equal(key, id);
    return [image, { ...image, id: '../invalid' }];
  };
  const response = await get(plain.headers.get('etag')!);
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.ok(html.includes('<img loading="lazy" src="/ui/images/' + image.id + '"'));
  assert.ok(html.includes('href="#comment-' + comment_id + '"') && html.includes('id="comment-' + comment_id + '"'));
  assert.doesNotMatch(html, /\.\.\/invalid|<object|<embed/);
  const policy = 'content-security-policy';
  assert.match(response.headers.get(policy)!, /img-src data: 'self';/);
  const cached = await get(response.headers.get('etag')!);
  assert.equal(cached.status, 304);
  assert.equal(cached.headers.get(policy), response.headers.get(policy));
  assert.equal((await get('', '/ui')).headers.get(policy), plain.headers.get(policy));
  const url = new URL('/ui/i/'+id+'/body','https://example.test');
  const target = uiTarget(url,'POST');
  assert.ok(target?.kind==='write');
  const edit = (body:string) => serveUi(new Request(url,{method:'POST',
    body:new URLSearchParams({return:'/ui/i/'+id,'v.body':'1',body})}),target,host);
  assert.equal((await edit('First edit')).status,303);
  const conflict = await edit('Concurrent edit');
  assert.equal(conflict.status,409);
  assert.match(conflict.headers.get(policy)!, /img-src data: 'self';/);
  assert.ok((await conflict.text()).includes('/ui/images/'+image.id));
  host.issueImages = async () => [];
  const empty = await get(response.headers.get('etag')!);
  assert.equal(empty.status, 200);
  assert.equal(empty.headers.get(policy), plain.headers.get(policy));
});
