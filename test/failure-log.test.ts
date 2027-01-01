/** Pins what the Worker answers and logs when the database fails, on every route that reads it. */
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import type { Caller, Environment } from '../src/service/index.ts';
import { handleRequest } from '../src/service/index.ts';

const readLimit = "D1_ERROR: Your account has exceeded D1's free tier daily row read limit. Upgrade to a paid plan or wait until tomorrow (midnight UTC) to continue. See https://developers.cloudflare.com/d1/platform/limits/ for more details.";
const caller: Caller = { actor: { id: 'access:owner', kind: 'human' }, access: 'write' };

function errorLines(t: TestContext): unknown[][] {
  const lines: unknown[][] = [];
  t.mock.method(console, 'error', (...args: unknown[]) => { lines.push(args); });
  return lines;
}

function failingEnvironment(failure: Error): Environment {
  const statement = { bind: () => statement, all: async () => { throw failure; } };
  return { DB: { prepare: () => statement, batch: async () => { throw failure; } }, ALLOWED_ORIGINS: '[]',
    ACCESS_TEAM_DOMAIN: 'issues.cloudflareaccess.com', ACCESS_AUD: 'audience', ACCESS_ACTORS: '["access:owner"]' };
}

const requests = {
  '/mcp': { op: 'list', request: () => new Request('https://issues.example/mcp', { method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list', arguments: { project: 'marker-project' } } }) }) },
  '/v1/operations': { op: 'list', request: () => new Request('https://issues.example/v1/operations', { method: 'POST',
    headers: { 'content-type': 'application/json' }, body: JSON.stringify({ op: 'list', project: 'marker-project' }) }) },
  '/v1/version': { op: undefined, request: () => new Request('https://issues.example/v1/version') },
  '/ui': { op: undefined, request: () => new Request('https://issues.example/ui/i/pd-1') },
} as const;

async function answer(route: keyof typeof requests, failure: Error) {
  const response = await handleRequest(requests[route].request(), failingEnvironment(failure), async () => caller);
  const body = await response.json() as { error?: unknown; result?: { isError: boolean; structuredContent: { error: unknown } } };
  return { status: response.status, error: route === '/mcp' ? body.result?.structuredContent.error : body.error };
}

for (const route of Object.keys(requests) as (keyof typeof requests)[]) {
  const { op } = requests[route];
  const at = op === undefined ? { route } : { route, op };

  for (const limit of ['read', 'write'] as const) {
    test(`${route} names the daily row ${limit} limit to the caller and the log`, async t => {
      const lines = errorLines(t);
      const failed = await answer(route, new Error(readLimit.replace('row read', `row ${limit}`)));
      assert.equal(failed.status, route === '/mcp' ? 200 : 503);
      assert.deepEqual(failed.error, { code: 'storage_limit_reached', message: `The database reached its daily row ${limit} limit. It works again after 00:00 UTC.` });
      assert.deepEqual(lines, [[{ event: 'storage_limit_reached', ...at, limit }]]);
    });
  }

  test(`${route} logs an unexpected failure once and keeps its message from the caller`, async t => {
    const lines = errorLines(t);
    const failed = await answer(route, new Error('D1_ERROR: no such table: issues', { cause: new Error(`near token ${'a1'.repeat(16)}`) }));
    assert.equal(failed.status, route === '/mcp' ? 200 : 500);
    assert.deepEqual(failed.error, { code: 'internal_error', message: 'The operation could not complete.' });
    assert.deepEqual(lines, [[{ event: 'unexpected_failure', ...at, error: 'Error: D1_ERROR: no such table: issues <- Error: near token [redacted]' }]]);
  });
}

test('a refused operation logs nothing', async t => {
  const lines = errorLines(t);
  const response = await handleRequest(new Request('https://issues.example/v1/operations', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ op: 'list', limit: 0 }) }), failingEnvironment(new Error('unreachable')), async () => caller);
  assert.equal(response.status, 400);
  assert.deepEqual(lines, []);
});

test('MCP 400s log fixed reasons without input, actor or database access',async t=>{
  const lines:unknown[][]=[];
  t.mock.method(console,'warn',(...args:unknown[])=>{lines.push(args);});
  const env=failingEnvironment(new Error('Unexpected D1 access'));
  const prepare=t.mock.method(env.DB,'prepare'),batch=t.mock.method(env.DB,'batch');
  const ping={jsonrpc:'2.0',method:'ping',id:1};
  const call=(body:unknown,extra:Record<string,string>={})=>handleRequest(new Request('https://issues.example/mcp',{
    method:'POST',headers:{'content-type':'application/json',accept:'application/json, text/event-stream',...extra},
    body:typeof body==='string'?body:JSON.stringify(body),
  }),env,async()=>caller);
  for (const [reason,body,code] of [
    ['protocol',ping,-32600],['missing_body',undefined,-32700],['invalid_json','{private',-32700],
    ['envelope',{private:true},-32600],['missing_id',{jsonrpc:'2.0',method:'private'},-32600],
    ['invalid_id',{...ping,id:{private:true}},-32600],
  ] as const) {
    const response=await call(body,reason==='protocol'?{'mcp-protocol-version':'private'}:{});
    assert.equal(response.status,400);
    const json=await response.json() as {id:unknown;error:{code:number}};
    assert.equal(json.id,null);
    assert.equal(json.error.code,code);
    assert.deepEqual(lines.splice(0),[[{event:'mcp_request_rejected',reason}]]);
  }
  assert.equal((await call(ping)).status,200);
  assert.equal((await call({...ping,method:'tools/call',params:{name:'private'}})).status,200);
  assert.equal((await call(ping,{accept:'application/json'})).status,406);
  assert.deepEqual(lines,[]);
  assert.equal(prepare.mock.callCount()+batch.mock.callCount(),0);
});
