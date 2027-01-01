// Exercises the built Worker with local workerd and D1; only JWKS delivery is substituted.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Miniflare, Response as MiniflareResponse, type Request as MiniflareRequest } from 'miniflare';
import { SCHEMA_STATEMENTS, SCHEMA_VERSION } from "../src/records/persistence/schema.ts";
import { pageScript } from "../src/service/ui/index.ts";
import { runTeamTrial } from './fixtures/team-trial.ts';

const bundleUrl = new URL('../.cloudflare/output/v0/workers/default/bundle/index.js', import.meta.url);
const bundle = await readFile(bundleUrl, 'utf8');
const issuer = 'https://polylinedb-integration.cloudflareaccess.com';
const audience = 'polylinedb-local-worker';
const pair = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048,
  publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
const publicKey = await crypto.subtle.exportKey('jwk', pair.publicKey);
const jwksRequests: string[] = [];
let firstKeysAsked = () => {};
const firstKeys = new Promise<void>(resolve => { firstKeysAsked = resolve; });

async function assertion(overrides: Record<string, unknown> = {}): Promise<string> {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const unsigned = `${encode({ alg: 'RS256', kid: 'local-test' })}.${encode({
    iss: issuer, aud: [audience], sub: 'owner', iat: now - 1, exp: now + 300, ...overrides,
  })}`;
  const signature = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', pair.privateKey, new TextEncoder().encode(unsigned));
  return `${unsigned}.${Buffer.from(signature).toString('base64url')}`;
}

let publicReads=0,scans=0,releases=0;
const runtime = new Miniflare({
  unsafeTriggerHandlers: true,
  host: '127.0.0.1', cf: false, telemetry: { enabled: false },
  workers: [{
    config: {
      name: 'polylinedb-built-worker', compatibilityDate: '2026-09-25',
      manifest: { mainModule: 'index.js', modules: { 'index.js': { type: 'esm', contents: bundle } } },
      env: {
        PUBLIC_RELEASE_REPOSITORIES: {type:'text',value:'example/parser'},
        PUBLIC_PULL_PROJECT: {type:'text',value:'parser'},
        PUBLIC_PULL_REPOSITORIES: {type:'text',value:'example/parser'},
        PUBLIC_TARGET_METRICS: {type:'text',value:JSON.stringify({project:'parser',repository:'example/stats',from:1,
          coverage:{metric:'Coverage',version:1},subjects:{app:'App'}})},
        IMAGES: { type:'r2', name:'test-images' },
        IMAGE_ACCOUNT: {type:'text',value:'a'.repeat(32)},
        IMAGE_BUCKET: {type:'text',value:'test-images'},
        IMAGE_ACCESS_KEY_ID: {type:'text',value:'test'},
        IMAGE_SECRET_ACCESS_KEY: {type:'text',value:'local-only'},
        DB: { type: 'd1', name: 'polylinedb-built-worker' },
        ACCESS_TEAM_DOMAIN: { type: 'text', value: 'polylinedb-integration.cloudflareaccess.com' },
        ACCESS_AUD: { type: 'text', value: audience },
        ACCESS_ACTORS: { type: 'text', value: JSON.stringify(['access:owner', { actor: 'access:viewer', role: 'reader' },
          { actor: 'service:codex-token', role: 'agent', label: 'Codex' }, { actor: 'service:claude-token', role: 'agent' }]) },
        ALLOWED_ORIGINS: { type: 'text', value: '["https://local-client.example"]' },
      },
    },
    dev: {
      unsafeRegisterWorker: false,
      outboundService: {
        type: 'fetcher',
        handler(request: MiniflareRequest) {
          if(request.url==='https://api.github.com/repos/example/parser/releases/latest'){
            releases++;
            assert.equal(request.headers.get('Authorization'),null);
            return MiniflareResponse.json({id:7,url:'https://api.github.com/repos/example/parser/releases/7',
              published_at:'2020-01-02T03:04:05Z',draft:false,prerelease:false});
          }
          if(request.url.startsWith('https://api.github.com/repos/example/parser/pulls?')){
            scans++;
            assert.equal(request.headers.get('Authorization'),null);
            assert.equal(request.headers.get('Cookie'),null);
            const time=new Date(Date.now()-1000).toISOString();
            return MiniflareResponse.json([{number:18,base:{ref:'main',repo:{full_name:'example/parser'}},
              head:{ref:'work',sha:'a'.repeat(40)},updated_at:time,merged_at:time}]);
          }
          if(request.url==='https://api.github.com/repos/example/parser/pulls/17'){
            publicReads++;
            if(publicReads===2) return new MiniflareResponse(null,{status:302,headers:{Location:"https://api.github.com/repos/example/parser/pulls/17"}});
            assert.equal(request.headers.get('Authorization'),null);
            assert.equal(request.headers.get('Cookie'),null);
            return MiniflareResponse.json({number:17,state:'open',draft:false,merged:false});
          }
          if(request.url==='https://api.github.com/repos/example/stats/branches/targets'){
            assert.equal(request.headers.get('Authorization'),null);
            return MiniflareResponse.json({commit:{sha:'c'.repeat(40)}});
          }
          if(request.url==='https://raw.githubusercontent.com/example/stats/'+'c'.repeat(40)+'/generation.jsonl'){
            assert.equal(request.headers.get('Cookie'),null);
            return MiniflareResponse.json({target:'app',pin:'a'.repeat(40),sha:'b'.repeat(40),versions:{ruby:'4.0'},
              value_coverage:{typed:2,total:3,percentage:66.66,files:2,unread:0,templates_left_out:1,
                measured_at:'2024-01-01T00:00:00Z',infer_types:true,check_tests:true}});
          }
          assert.equal(request.url, `${issuer}/cdn-cgi/access/certs`, 'Unexpected Worker egress is forbidden');
          assert.equal(request.method, 'GET');
          jwksRequests.push(request.url);
          if (jwksRequests.length === 1) { firstKeysAsked(); return new Promise<never>(() => {}); }
          return MiniflareResponse.json({ keys: [{ ...publicKey, kid: 'local-test', alg: 'RS256', use: 'sig' }] });
        },
      },
    },
  }],
});

function record(value: unknown): Record<string, unknown> {
  assert.ok(value !== null && typeof value === 'object' && !Array.isArray(value));
  return value as Record<string, unknown>;
}

try {
  const database = await runtime.getD1Database('DB');
  await database.batch(SCHEMA_STATEMENTS.map(sql => database.prepare(sql)));
  await database.prepare(await readFile(new URL('../migrations/tool-usage.sql',import.meta.url),'utf8')).run();
  const imageSchema = await readFile(new URL('../migrations/issue-images.sql',import.meta.url),'utf8');
  await database.batch(imageSchema.split(';').filter(q=>q.trim()).map(q=>database.prepare(q)));
  const owner = await assertion();
  const post = (path: string, body: unknown, token: string | null = owner) => runtime.dispatchFetch(`http://polylinedb.test${path}`, {
    method: 'POST', headers: {
      'content-type': 'application/json', accept: 'application/json, text/event-stream',
      'mcp-protocol-version': '2025-11-25',
      ...(token === null ? {} : { 'cf-access-jwt-assertion': token }),
    }, body: JSON.stringify(body),
  });
  const http = async (operation: unknown, expectedStatus = 200) => {
    const response = await post('/v1/operations', operation);
    const output = record(await response.json());
    assert.equal(response.status, expectedStatus, JSON.stringify(output));
    return output;
  };
  let requestId = 0;
  const rpc = async (method: string, params: Record<string, unknown> = {}, token = owner, path = '/mcp') => {
    const response = await post(path, { jsonrpc: '2.0', id: ++requestId, method, params }, token);
    assert.equal(response.status, 200);
    const message = record(await response.json());
    assert.equal(message.id, requestId);
    assert.equal(message.jsonrpc, '2.0');
    assert.equal(message.error, undefined);
    return record(message.result);
  };

  // A client that hangs up while the Worker fetches the signing keys must not take the next requests down with it.
  const hangup = new AbortController();
  const gone = runtime.dispatchFetch('http://polylinedb.test/v1/version', { headers: { 'cf-access-jwt-assertion': owner }, signal: hangup.signal }).catch(() => {});
  await firstKeys;
  hangup.abort();
  await gone;
  for (let i = 0; i < 2; i++) assert.equal((await runtime.dispatchFetch('http://polylinedb.test/v1/version',
    { headers: { 'cf-access-jwt-assertion': owner }, signal: AbortSignal.timeout(4000) })).status, 200);
  assert.equal((await post('/v1/operations', { op: 'actor' }, null)).status, 401);
  const denied = await post('/v1/operations', { op: 'actor' }, await assertion({ sub: 'intruder' }));
  assert.equal(denied.status, 403, await denied.text());
  assert.equal((await post('/v1/operations', { op: 'actor' }, await assertion({ aud: ['wrong-audience'] }))).status, 401);
  const parts = owner.split('.');
  parts[1] = Buffer.from(JSON.stringify({ iss: issuer, aud: [audience], sub: 'owner', exp: Math.floor(Date.now() / 1000) + 600 })).toString('base64url');
  assert.equal((await post('/v1/operations', { op: 'actor' }, parts.join('.'))).status, 401);
  assert.deepEqual(await http({ op: 'actor' }), { actor: 'access:owner' });

  const created = record((await http({ op: 'create', prefix: 'pd', request_id: crypto.randomUUID(), tool: 'compiler', project: 'parser', body: 'Built Worker persistence' })).issue);
  assert.equal(created.created_by, 'access:owner');
  assert.equal(created.body, 'Built Worker persistence');
  const id = created.id;
  assert.equal(typeof id, 'string');
  const initialized = await rpc('initialize', {
    protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'local-integration', version: '1' },
  });
  assert.equal(initialized.protocolVersion, '2025-11-25');
  const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(record(initialized.serverInfo).version, manifest.version);
  const cwd = fileURLToPath(new URL('../', import.meta.url));
  const expectedCommit = execFileSync('git', ['status', '--porcelain', '--untracked-files=all'], { cwd, encoding: 'utf8' }).trim() === ''
    ? execFileSync('git', ['rev-parse', 'HEAD'], { cwd, encoding: 'utf8' }).trim() : null;
  const serverInfo = await rpc('tools/call', { name: 'server_info', arguments: {} });
  assert.equal(serverInfo.isError, false);
  const expectedInfo = { package_version: manifest.version, git_commit: expectedCommit, schema_version: SCHEMA_VERSION };
  assert.deepEqual(serverInfo.structuredContent, expectedInfo);
  const version = await runtime.dispatchFetch('http://polylinedb.test/v1/version', {
    headers: { 'cf-access-jwt-assertion': owner },
  });
  assert.equal(version.status, 200);
  assert.deepEqual(await version.json(), expectedInfo);
  const notified = await post('/mcp', { jsonrpc: '2.0', method: 'notifications/initialized' });
  assert.equal(notified.status, 202);
  assert.equal(await notified.text(), '');
  const rootsChanged = await post('/mcp', { jsonrpc: '2.0', method: 'notifications/roots/list_changed' });
  assert.equal(rootsChanged.status, 202);
  assert.equal(await rootsChanged.text(), '');
  const listed = await rpc('tools/list');
  assert.ok(Array.isArray(listed.tools));
  assert.ok(listed.tools.map((tool) => record(tool).name).includes('update'));
  for (const [name, filters] of [['list',{}],['search',{query:'persistence'}],['dependency_worklist',{state:'ready'}]] as const) {
    const compact = async (options: Record<string,unknown>) => {
      const response = await rpc('tools/call', { name, arguments: { project:'parser', ...filters, ...options } });
      assert.equal(response.isError,false,JSON.stringify(response));
      return record(response.structuredContent);
    };
    const brief = await compact({view:'brief'});
    assert.ok(Array.isArray(brief.issues));
    assert.deepEqual(brief.issues.map(row=>record(row).id),[id]);
    assert.equal('body' in record(brief.issues[0]),false);
    assert.equal('matches' in brief,false);
    assert.deepEqual(await compact({count_only:true}),{counts:[{status:'open',priority:2,count:1}]});
  }
  const shown = await rpc('tools/call', { name: 'show', arguments: { id } });
  assert.equal(shown.isError, false);
  assert.equal(record(record(shown.structuredContent).issue).body, 'Built Worker persistence');
  const updated = await rpc('tools/call', { name: 'update', arguments: {
    id, changes: [{ field: 'body', expected: 1, value: 'Changed through MCP' }],
  } });
  assert.equal(updated.isError, false);
  assert.equal(record(record(record(updated.structuredContent).issue).versions).body, 2);
  const conflict = await http({ op: 'update', id, changes: [
    { field: 'priority', expected: 1, value: 0 }, { field: 'body', expected: 1, value: 'Stale HTTP edit' },
  ] }, 409);
  assert.equal(record(conflict.error).code, 'conflict');
  const toolConflict = await rpc('tools/call', { name: 'update', arguments: {
    id, changes: [{ field: 'body', expected: 1, value: 'Stale MCP edit' }],
  } });
  assert.equal(toolConflict.isError, true);
  assert.equal(record(record(toolConflict.structuredContent).error).code, 'conflict');
  const final = record((await http({ op: 'show', id })).issue);
  assert.equal(final.body, 'Changed through MCP');
  assert.equal(final.priority, 2);
  assert.equal(record(final.versions).priority, 1);
  const stored = await database.prepare('SELECT body, body_v, priority, priority_v, created_by FROM issues WHERE id = ?').bind(id).first();
  assert.deepEqual(stored, { body: 'Changed through MCP', body_v: 2, priority: 2, priority_v: 1, created_by: 'access:owner' });
  const feed = await http({ op: 'changes', since: 0, limit: 1 });
  assert.ok(Array.isArray(feed.changes));
  const firstChange = record(feed.changes[0]);
  assert.deepEqual([firstChange.seq, firstChange.issue_id, firstChange.kind, firstChange.fields], [1, id, 'created', []]);
  assert.equal(feed.next_since, 1);
  assert.equal(typeof feed.incarnation, 'string');
  const rest = await http({ op: 'changes', since: feed.next_since, incarnation: feed.incarnation, limit: 10 });
  assert.ok(Array.isArray(rest.changes));
  assert.deepEqual(rest.changes.map(change => record(change).kind), ['updated']);
  assert.equal(rest.next_since, 2);
  const mismatch = await http({ op: 'changes', since: 1, incarnation: 'f'.repeat(32) }, 409);
  assert.equal(record(mismatch.error).code, 'incarnation_mismatch');
  assert.deepEqual(record(record(mismatch.error).details), { incarnation: feed.incarnation, next_since: 2 });
  assert.ok(listed.tools.map(tool => record(tool).name).includes('changes'));
  assert.ok(listed.tools.map(tool => record(tool).name).includes('memory_context'));
  const memoryRequest = { project: 'parser', prefix: 'pd', request_id: crypto.randomUUID(), title: 'Build fact', body: 'Verified in workerd' };
  const memoryCreated = await rpc('tools/call', { name: 'memory_create', arguments: memoryRequest });
  assert.equal(memoryCreated.isError, false);
  const memory = record(record(memoryCreated.structuredContent).memory);
  assert.equal(memory.id, 'pd-m1');
  assert.equal(memory.created_by, 'access:owner');
  const afterMemory = await http({ op: 'changes', since: 2, incarnation: feed.incarnation });
  assert.deepEqual(afterMemory.changes, []);
  assert.equal(afterMemory.next_since, 2);
  const waitTool = listed.tools.map(record).find(tool => tool.name === 'wait');
  assert.ok(waitTool);
  assert.equal(record(waitTool.annotations).readOnlyHint, true);
  assert.equal(record(waitTool.annotations).destructiveHint, false);
  const eventsBefore = await database.prepare('SELECT COUNT(*) AS n FROM change_events').first();
  const quiet = await http({ op: 'wait', since: afterMemory.next_since, incarnation: feed.incarnation, timeout: 1, kinds: ['commented'] });
  assert.deepEqual(quiet.changes, []);
  assert.equal(quiet.next_since, afterMemory.next_since);
  assert.equal(quiet.incarnation, feed.incarnation);
  assert.deepEqual(await database.prepare('SELECT COUNT(*) AS n FROM change_events').first(), eventsBefore);
  const waiting = http({ op: 'wait', since: quiet.next_since, incarnation: quiet.incarnation, timeout: 5, kinds: ['commented'] });
  await new Promise(resolve => setTimeout(resolve, 300));
  const committedAt = Date.now();
  await http({ op: 'comment', id, body: 'arrived while waiting' });
  const matched = await waiting;
  const waitedMs = Date.now() - committedAt;
  assert.ok(waitedMs < 2000, `wait returned ${waitedMs}ms after the comment`);
  assert.equal(record(Array.isArray(matched.changes) ? matched.changes[0] : undefined).kind, 'commented');
  const continued = await http({ op: 'wait', since: matched.next_since, incarnation: matched.incarnation, timeout: 0, kinds: ['commented'] });
  assert.deepEqual(continued.changes, []);
  assert.equal(continued.next_since, matched.next_since);
  const memoryUpdated = record((await http({ op: 'memory_update', project: 'parser', id: memory.id, title: 'Build fact', body: 'Shared HTTP and MCP state', expected: 1 })).memory);
  assert.equal(memoryUpdated.version, 2);
  const memoryContext = await rpc('tools/call', { name: 'memory_context', arguments: { project: 'parser' } });
  assert.equal(memoryContext.isError, false);
  const context = record(memoryContext.structuredContent);
  assert.equal(context.project, 'parser');
  assert.deepEqual(context.store, { kind: 'cloud', url: 'http://polylinedb.test' });
  assert.deepEqual(context.memories, [memoryUpdated]);
  assert.equal(context.memory_revision, undefined);
  const observation = await rpc('tools/call', { name: 'memory_context', arguments: { project: 'parser', with_revision: true } });
  const token = record(observation.structuredContent).memory_revision;
  assert.equal(typeof token, 'string');
  assert(Array.isArray(observation.content));
  assert.deepEqual(JSON.parse(String(record(observation.content[0]).text)), observation.structuredContent);
  const current = await http({ op: 'show', id, observed_memory_revision: token });
  assert.deepEqual(current.memory_freshness, { status: 'current', project: 'parser' });
  assert.equal(record(record(record(listed.tools.find(tool => record(tool).name === 'show')).inputSchema).properties).observed_memory_revision !== undefined, true);
  const memoryConflict = await rpc('tools/call', { name: 'memory_delete', arguments: { project: 'parser', id: memory.id, expected: 1 } });
  assert.equal(memoryConflict.isError, true);
  assert.equal(record(record(memoryConflict.structuredContent).error).code, 'memory_conflict');
  assert.equal(record((await http({ op: 'memory_show', project: 'other', id: memory.id }, 404)).error).code, 'memory_not_found');
  assert.deepEqual(await database.prepare('SELECT body, version, created_by FROM memories WHERE id = ?').bind(memory.id).first(),
    { body: 'Shared HTTP and MCP state', version: 2, created_by: 'access:owner' });
  await http({ op: 'memory_delete', project: 'parser', id: memory.id, expected: 2 });
  const stale = await rpc('tools/call', { name: 'show', arguments: { id, observed_memory_revision: token } });
  assert.equal(stale.isError, false);
  assert.deepEqual(record(stale.structuredContent).memory_freshness, { status: 'stale', project: 'parser', reason: 'memory_changed' });
  assert(Array.isArray(stale.content));
  assert.deepEqual(JSON.parse(String(record(stale.content[0]).text)), stale.structuredContent);
  assert.equal(record((await http({ op: 'memory_create', ...memoryRequest }, 409)).error).code, 'memory_deleted');
  const blocker = record((await http({ op: 'create', prefix: 'pd', request_id: crypto.randomUUID(), tool: 'compiler', project: 'other', body: 'Prerequisite' })).issue);
  const graphRequest = { dependent_id: id, blocker_id: blocker.id, expected_revision: 1, request_id: crypto.randomUUID() };
  const graphAdded = await rpc('tools/call', { name: 'dependency_add', arguments: graphRequest });
  assert.equal(graphAdded.isError, false);
  const receipt = record(record(graphAdded.structuredContent).dependency); assert.equal(receipt.outcome, 'added'); assert.equal(receipt.revision, 2);
  const graph = await http({ op: 'dependency_list', dependent_id: id }); assert.equal(graph.revision, 2); assert.deepEqual(graph.blockers, [{ id: blocker.id, project: 'other', status: 'open' }]);
  const blocked = await rpc('tools/call', { name: 'dependency_worklist', arguments: { state: 'blocked', project: 'parser' } });
  assert.ok(Array.isArray(record(blocked.structuredContent).issues));
  assert.equal(record((await http({ op: 'close', id, expected: 1 }, 409)).error).code, 'dependency_blocked');
  await http({ op: 'close', id, expected: 1, force: true, reason: 'Approved prerequisite exception' });
  const shownException = await http({ op: 'show', id }); assert.ok(Array.isArray(shownException.comments));
  assert.equal(record(shownException.comments[0]).created_by, 'access:owner');
  assert.equal(record((await http({ op: 'dependency_remove', ...graphRequest, expected_revision: 2, request_id: crypto.randomUUID() })).dependency).outcome, 'removed');
  assert.deepEqual(record((await http({ op: 'dependency_add', ...graphRequest })).dependency), receipt);
  assert.deepEqual((await http({ op: 'dependency_list', dependent_id: id })).blockers, []);
  const staleGraph = await http({ op: 'dependency_add', ...graphRequest, request_id: crypto.randomUUID() }, 409);
  assert.equal(record(staleGraph.error).code, 'dependency_conflict'); assert.equal(record(record(record(staleGraph.error).details).current).revision, 3);
  const full = await rpc('tools/list', {}, owner, '/mcp?tools=all');
  assert.ok(Array.isArray(full.tools));
  assert.equal(listed.tools.length, 43);
  const claimTools: Record<string, unknown>[] = full.tools.map(record);
  for (const name of ['claim_show', 'claim_list', 'claim_acquire', 'claim_renew', 'claim_release']) {
    const tool = claimTools.find(candidate => candidate.name === name); assert.ok(tool); assert.equal(typeof tool.description, 'string');
    assert.equal(record(tool.inputSchema).additionalProperties, false); assert.equal(record(tool.annotations).readOnlyHint, name === 'claim_show' || name === 'claim_list');
    assert.equal(record(tool.annotations).idempotentHint, true);
  }
  const observed = await rpc('tools/call', { name: 'claim_show', arguments: { issue_id: id } }); assert.equal(observed.isError, false);
  const currentClaim = record(record(observed.structuredContent).claim); assert.equal(currentClaim.state, 'never_claimed');
  const claimArgs = { issue_id: id, incarnation: currentClaim.store_incarnation, session_id: crypto.randomUUID(), request_id: crypto.randomUUID(), agent_label: 'Codex' };
  const claimOwner = await rpc('tools/call', { name: 'claim_acquire', arguments: claimArgs }); assert.equal(claimOwner.isError, false); const lease = record(record(claimOwner.structuredContent).claim_receipt);
  const claim_proof = { issue_id: id, incarnation: lease.incarnation, session_id: lease.session_id, generation: lease.generation };
  assert.equal(record((await http({ op: 'reopen', id, expected: 2 }, 409)).error).code, 'claim_required');
  const reopened = await rpc('tools/call', { name: 'reopen', arguments: { id, expected: 2, claim_proof } }); assert.equal(reopened.isError, false);
  const renewed = await http({ op: 'claim_renew', claim_proof, expected_revision: 1, request_id: crypto.randomUUID(), ttl: 30 }); assert.equal(record(renewed.claim_receipt).revision, 2);
  const replayed = await rpc('tools/call', { name: 'claim_acquire', arguments: claimArgs }); assert.deepEqual(replayed.structuredContent, claimOwner.structuredContent);
  const released = await rpc('tools/call', { name: 'claim_release', arguments: { claim_proof, expected_revision: 2, request_id: crypto.randomUUID() } }); assert.equal(released.isError, false);
  const listedClaims = await http({ op: 'claim_list', project: 'parser' }); assert.ok(Array.isArray(listedClaims.claims)); assert.equal(record(listedClaims.claims[0]).state, 'released');
  const claimDenied = await rpc('tools/call', { name: 'close', arguments: { id, expected: 3, force: true, reason: 'Exception', claim_proof } }); assert.equal(claimDenied.isError, true); assert.equal(record(record(claimDenied.structuredContent).error).code, 'claim_required');
  const invalidProof = await rpc('tools/call', { name: 'claim_acquire', arguments: { ...claimArgs, clock: 0 } }); assert.equal(invalidProof.isError, true); assert.equal(record(record(invalidProof.structuredContent).error).code, 'invalid_input');
  const as = async (token: string, operation: Record<string, unknown>, expectedStatus = 200) => {
    const response = await post('/v1/operations', operation, token);
    const output = record(await response.json());
    assert.equal(response.status, expectedStatus, JSON.stringify(output));
    return output;
  };
  const viewer = await assertion({ sub: 'viewer' });
  const codex = await assertion({ sub: '', common_name: 'codex-token' });
  const claude = await assertion({ sub: '', common_name: 'claude-token' });
  const rooms = await readFile(new URL('../migrations/agent-rooms.sql', import.meta.url), 'utf8');
  const legacy = rooms.replace(/^  kind TEXT NOT NULL .*$/m, "  kind TEXT NOT NULL CHECK(kind IN ('claude','codex','grok')),");
  assert.notEqual(legacy, rooms);
  const migration = legacy + '\n' + await readFile(new URL('../migrations/pd-run.sql', import.meta.url), 'utf8') + '\n' + await readFile(new URL('../migrations/role-mission.sql', import.meta.url), 'utf8') + '\n' + await readFile(new URL('../migrations/opening-term.sql', import.meta.url), 'utf8');
  await database.batch(migration.split(';').filter(sql => sql.trim()).map(sql => database.prepare(sql)));
  const names = await readFile(new URL('../migrations/room-projects.sql', import.meta.url), 'utf8');
  await database.batch(names.trim().split(/;\s*\n\s*\n/).map(sql => database.prepare(sql)));
  const retirement = await readFile(new URL("../migrations/team-retirement.sql", import.meta.url), "utf8");
  await database.batch(retirement.split(";").filter(sql => sql.trim()).map(sql => database.prepare(sql)));
  const aliases = await readFile(new URL('../migrations/agent-aliases.sql', import.meta.url), 'utf8');
  await database.batch(aliases.trim().split(/;\s*\n\s*\n/).map(sql => database.prepare(sql)));
  const reliefSchema = await readFile(new URL('../migrations/agent-relief.sql', import.meta.url), 'utf8');
  await database.batch(reliefSchema.split(';').filter(sql=>sql.trim()).map(sql=>database.prepare(sql)));
  const practiceSchema = await readFile(new URL('../migrations/role-practices.sql', import.meta.url), 'utf8');
  await database.batch([database.prepare(practiceSchema)]);
  const archiveSchema = await readFile(new URL("../migrations/practice-archive.sql", import.meta.url), "utf8");
  await database.batch(archiveSchema.trim().split(/;\s*\n\s*\n/).map(sql => database.prepare(sql)));
  const signals = await readFile(new URL("../migrations/mission-signals.sql", import.meta.url), "utf8");
  await database.batch(signals.trim().split(/;\s*\n\s*\n/).map(sql => database.prepare(sql)));

  const distance = await readFile(new URL("../migrations/mission-distance.sql",import.meta.url),"utf8");
  await database.batch(distance.split(";").filter(q=>q.trim()).map(q=>database.prepare(q)));
  const pulls = await readFile(new URL('../migrations/board-pull-requests.sql', import.meta.url), 'utf8');
  await database.batch(pulls.split(';').filter(sql=>sql.trim()).map(sql=>database.prepare(sql)));
  const faces = await readFile(new URL("../migrations/agent-faces.sql", import.meta.url), "utf8");
  await database.batch(faces.trim().split(/;\s*\n\s*\n/).map(sql => database.prepare(sql)));
  const launches = await readFile(new URL('../migrations/board-launches.sql', import.meta.url), 'utf8');
  await database.batch(launches.split(';').filter(sql=>sql.trim()).map(sql=>database.prepare(sql)));
  await database.prepare((await readFile(new URL('../migrations/release-times.sql', import.meta.url),'utf8')).trim()).run();
  const mergedPulls = await readFile(new URL('../migrations/merged-pulls.sql', import.meta.url), 'utf8');
  await database.batch(mergedPulls.split(';').filter(sql=>sql.trim()).map(sql=>database.prepare(sql)));
  const metrics = await readFile(new URL('../migrations/metrics.sql', import.meta.url), 'utf8');
  await database.batch(metrics.trim().split(/;\s*\n\s*\n/).map(sql => database.prepare(sql)));
  const renames = await readFile(new URL('../migrations/department-renames.sql', import.meta.url), 'utf8');
  await database.batch(renames.trim().split(/;\s*\n\s*\n/).map(sql => database.prepare(sql)));
  const reports = await readFile(new URL('../migrations/agent-reports.sql', import.meta.url), 'utf8');
  await database.batch(reports.split(';').filter(sql=>sql.trim()).map(sql=>database.prepare(sql)));
  const forums = await readFile(new URL('../migrations/forums.sql', import.meta.url), 'utf8');
  await database.batch(forums.trim().split(/;\s*\n\s*\n/).map(sql => database.prepare(sql)));
  const roomSessions = new Map([['dev',crypto.randomUUID()],['lead',crypto.randomUUID()]]);
  const roomCall = async (agent: string, name: string, args: Record<string,unknown> = {}) => {
    const answer = await rpc('tools/call', { name, arguments: { project:'parser', session_id: roomSessions.get(agent), ...(name === 'agent_register' ? { agent } : {}), ...args } },
      agent === 'dev' ? codex : claude);
    assert.equal(answer.isError, false, JSON.stringify(answer));
    return record(answer.structuredContent);
  };
  await roomCall('dev','agent_register',{room:'review',kind:'codex',model:'example',effort:'medium'});
  await roomCall('lead','agent_register',{room:'review',kind:'claude'});
  const forumIssue = record((await http({op:'create',labels:['ready'],prefix:'pd',request_id:crypto.randomUUID(),tool:'compiler',project:'parser',body:'Compare two designs'})).issue).id;
  const discuss = (action:string,args:Record<string,unknown>={})=>roomCall('dev','forum',{issue_id:forumIssue,action,...args});
  const organizer = {project:'parser',session_id:crypto.randomUUID()};
  await rpc('tools/call',{name:'agent_register',arguments:{...organizer,agent:'organizer',kind:'codex',room:'discussion'}});
  const opened = await rpc('tools/call',{name:'forum',arguments:{...organizer,action:'open',issue_id:forumIssue,
    participants:['dev','lead'],moderator:'lead',first_due:Date.now()+600000,second_due:Date.now()+1200000}});
  assert.equal(opened.isError,false,JSON.stringify(opened));
  await database.prepare(await readFile(new URL('../migrations/board-timezones.sql', import.meta.url),'utf8')).run();
  const changeZone = async (zone:string) => {
    const result = await runtime.dispatchFetch('http://polylinedb.test/ui/board?project=parser',{
      method:'POST',redirect:'manual',body:'timezone='+encodeURIComponent(zone),
      headers:{origin:'http://polylinedb.test','content-type':'application/x-www-form-urlencoded','cf-access-jwt-assertion':owner},
    });
    assert.equal(result.status,303);
  };
  await changeZone('America/New_York');
  const pageInZone = async (path:string) => {
    const result = await runtime.dispatchFetch('http://polylinedb.test/ui/'+path,{headers:{'cf-access-jwt-assertion':owner}});
    assert.equal(result.status,200,path);
    return result.text();
  };
  const updateTime = database.prepare("UPDATE agent_tags SET last_check=? WHERE project='parser' AND name='dev'");
  for (const [utc,local] of [['06:59','01:59'],['07:00','03:00']]) {
    await updateTime.bind(Date.parse('2026-03-08T'+utc+':00Z')).run();
    assert.ok((await pageInZone('board?project=parser&agent=dev')).includes('2026-03-08 '+local+' America/New_York'),local);
  }
  await updateTime.bind(Date.now()).run();
  for (const path of ['i/'+forumIssue,'projects/parser','rooms?project=parser','rooms?project=parser&forum='+forumIssue]) {
    assert.ok((await pageInZone(path)).includes('America/New_York'),path);
  }
  await changeZone('Asia/Tokyo');
  const initial = await discuss('draft',{body:'Compare failure rates',role:'developer',premise_version:1});
  assert.equal(record((initial.participants as unknown[]).find(p=>record(p).name==='dev')).model,'example');
  const forumLease = await rpc('tools/call',{name:'claim_acquire',arguments:initial.claim_acquire},codex);
  assert.equal(forumLease.isError,false,JSON.stringify(forumLease));
  const turn = await discuss('read');
  const posted = await discuss('post',{body:'Measure first',round:1,generation:turn.generation,after:0,premise_version:1});
  assert.equal((await rpc('tools/call',{name:'claim_release',arguments:posted.claim_release},codex)).isError,false);
  const unopened = await roomCall('lead','forum',{issue_id:forumIssue,action:'read'});
  assert.deepEqual(unopened.entries,[]);
  const sent = await roomCall('lead','send',{room:'review',body:'Review',mentions:['dev'],urgency:'now'});
  assert.equal((await roomCall('dev','check')).urgent,1);
  const received = await roomCall('dev','inbox');
  assert.ok(Array.isArray(received.messages));
  assert.equal(record(received.messages[0]).id,sent.message);
  assert.equal((await roomCall('lead','check',{message:sent.message})).seen,1);
  const discoverySession = crypto.randomUUID();
  const listing = await rpc('tools/call',{name:'pd_run',arguments:{session_id:discoverySession}});
  const choices = record(listing.structuredContent);
  assert.equal(choices.next,'choose_project');
  assert.ok(Array.isArray(choices.projects) && choices.projects.some(entry=>record(entry).project==='parser'));
  const startup = await rpc('tools/call',{name:'pd_run',arguments:{project:'parser',session_id:discoverySession}});
  assert.equal(record(startup.structuredContent).next,'confirm_role');
  const job = await roomCall('lead','team_role_define',{role:'開発',purpose:'実装',mission:'届ける'});
  const approval = await runtime.dispatchFetch('http://polylinedb.test/ui/board?project=parser',{method:'POST',headers:{origin:'http://polylinedb.test','content-type':'application/x-www-form-urlencoded','cf-access-jwt-assertion':owner},body:'job='+job.id+'&decision=approve',redirect:'manual'});
  assert.equal(approval.status,303);
  await roomCall('lead','team_role_join',{role:'開発'});
  await roomCall('lead','department',{action:'define',metric:'Wrong types',confirms:'No type is wrong',method:'Run the app',unit:'件',direction:'down'});
  await roomCall('lead','department',{action:'follow',metric:'Wrong types',role:'開発',kind:'guard',reason:'Its mission'});
  await roomCall('lead','department',{action:'target',metric:'Wrong types',value:0,owner_words:'Zero',approved_at:Date.now()});
  const treeSql = await readFile(new URL('../migrations/metric-tree.sql',import.meta.url),'utf8');
  await database.batch(treeSql.split(';').filter(sql=>sql.trim()).map(sql=>database.prepare(sql)));
  const neutralSql = await readFile(new URL('../migrations/neutral-metrics.sql',import.meta.url),'utf8');
  await database.batch(neutralSql.trim().split(/;\s*\n\s*\n/).map(sql=>database.prepare(sql)));
  await roomCall('lead','department',{action:'define',metric:'Composition',confirms:'Share by source',method:'Count each source',unit:'%',direction:'neutral'});
  assert.ok(JSON.stringify(await roomCall('dev','department',{action:'metrics'})).includes('"direction":"neutral"'));
  await roomCall('lead','department',{action:'arrange',metric:'Wrong types',path:JSON.stringify(['Reliable','Correctness']),hypotheses:'[]'});
  const measurement = {action:'record',metric:'Wrong types',subject:'Shop',value:0,causes:[],measured_at:Date.now(),evidence:'run 1'};
  await roomCall('dev','department',measurement);
  await roomCall('dev','department',measurement);
  const standing = JSON.stringify(await roomCall('dev','department',{action:'metrics',role:'開発'}));
  assert.ok(standing.includes('"causes":[]') && standing.includes('Correctness'),standing);
  assert.ok(standing.includes('"met"') && standing.includes('Shop'),standing);
  assert.equal(((await roomCall('dev','department',{action:'history',metric:'Wrong types',subject:'Shop'})).values as unknown[]).length,1);
  const delayed=await roomCall('dev','department',{action:'record',metric:'Wrong types',subject:'Second',value:2,measured_at:Date.now(),evidence:'run 2'});
  const detail={action:'explain',metric:'Wrong types',id:delayed.id,subject:'Second',causes:[{name:'Other',count:2}],evidence:'audit'};
  assert.equal((await roomCall('lead','department',detail)).recorded,true);
  assert.equal((await roomCall('lead','department',detail)).recorded,false);
  assert.ok(JSON.stringify(await roomCall('dev','department',{action:'metrics'})).includes('"cause_evidence":"audit"'));
  await roomCall('dev','department',{action:'assign',role:'開発',issues:[forumIssue]});
  assert.ok(JSON.stringify(await roomCall('dev','department',{action:'issues',role:'開発'})).includes(String(forumIssue)));
  assert.ok((await pageInZone('today?project=parser')).includes('Wrong types'));
  const rule = await roomCall('lead','team_role_update',{role:'開発',scope:'project',slot:1,practice:'Share results',source:'Lead',decided_on:'2026-12-31'});
  assert.equal((await roomCall('dev','team_role_join',{role:'開発'})).leader,'lead');
  await roomCall('lead','department',{action:'define',metric:'Coverage',confirms:'Has types',method:'Value coverage',unit:'%',direction:'up'});
  for(let i=0;i<2;i++){
    const response=await runtime.dispatchFetch('http://polylinedb.test/cdn-cgi/local/scheduled?cron=15+1+*+*+*');
    assert.equal(response.status,200,await response.text());
  }
  const imported=await roomCall('dev','department',{action:'history',metric:'Coverage',subject:'App'});
  assert.equal((imported.values as unknown[]).length,1);
  assert.equal(record((imported.values as unknown[])[0]).value,66.66);
  const attributed = await roomCall('dev','team_pull_register',{role:'開発',url:'https://github.com/example/parser/pull/17'});
  assert.equal(attributed.registered_name,'dev');
  const tick=async()=>{const response=await runtime.dispatchFetch('http://polylinedb.test/cdn-cgi/local/scheduled'); assert.equal(response.status,200,await response.text());};
  await database.prepare('ALTER TABLE merged_pull_schedule RENAME TO pending_schedule').run();
  await tick();
  assert.equal(scans,0);
  assert.equal(releases,0);
  assert.equal(publicReads,1);
  await database.prepare('ALTER TABLE pending_schedule RENAME TO merged_pull_schedule').run();
  assert.equal(await database.prepare("SELECT state FROM board_pulls WHERE number=17").first('state'),'open');
  await tick();
  assert.equal(publicReads,1);
  await database.prepare("UPDATE board_pulls SET next_check=0 WHERE number=17").run();
  await tick();
  assert.equal(publicReads,2);
  assert.equal(scans,1);
  assert.equal(releases,1);
  assert.equal(await database.prepare("SELECT published FROM release_times WHERE project='parser'").first('published'),
    JSON.stringify({'example/parser':Date.parse('2020-01-02T03:04:05Z')}));
  assert.equal(await database.prepare("SELECT count(*) AS n FROM merged_pulls WHERE number=18 AND project='parser'").first('n'),1);
  assert.equal(await database.prepare("SELECT state FROM board_pulls WHERE number=17").first("state"),"open");
  const memberPage = await runtime.dispatchFetch('http://polylinedb.test/ui/board?project=parser&agent=dev',{headers:{'cf-access-jwt-assertion':owner}});
  assert.ok((await memberPage.text()).includes('example/parser#17'));
  assert.equal((await roomCall('dev','pd_run')).next,'resume');
  const available = record((await http({op:'create',labels:['ready','role:開発'],prefix:'pd',tool:'compiler',project:'parser',body:'Prepare release notes',request_id:crypto.randomUUID()})).issue);
  // The explicit department assignment outranks a legacy label at equal priority.
  const assigned = await roomCall('dev','check',{finished:true});
  assert.equal(assigned.next,'work');
  assert.equal(assigned.issue,forumIssue);
  await roomCall('dev','check',{task:String(forumIssue)});
  const suggestion = await roomCall('dev','check',{finished:true});
  assert.equal(suggestion.next,'work');
  assert.equal(suggestion.issue,available.id);
  const practices = (await roomCall('dev','pd_run')).practices;
  assert.ok(Array.isArray(practices) && record(practices[0]).revision === rule.revision);
  await roomCall('dev','check',{task:'検証',blocker:'手順を確認したい'});
  const board = await roomCall('lead','team_board');
  assert.ok(Array.isArray(board.agents));
  await roomCall('lead','help_comment',{topic:record(board.agents[0]).topic,body:'一緒に確認します'});
  assert.equal((await roomCall('dev','check')).unread,1);
  // Upgrade a populated D1 database while a member has an unread delivery.
  const roomSnapshot = async () => (await database.batch([
    'SELECT id,project,name,kind,task,blocker,topic,role,goal,next_check,status,last_check FROM agent_tags ORDER BY id',
    'SELECT * FROM agent_sessions ORDER BY project,actor,session_id',
    'SELECT * FROM room_members ORDER BY project,room,agent',
    'SELECT * FROM board_members ORDER BY joined',
    'SELECT * FROM room_delivery ORDER BY message,reader',
  ].map(sql => database.prepare(sql)))).map((result: {results: unknown[]}) => result.results);
  const beforeUpgrade = await roomSnapshot();
  const hostLabels = await readFile(new URL('../migrations/agent-host-label.sql', import.meta.url), 'utf8');
  await database.batch(hostLabels.split(';').filter(sql => sql.trim()).map(sql => database.prepare(sql)));
  assert.deepEqual(await roomSnapshot(), beforeUpgrade);
  assert.deepEqual((await database.prepare('PRAGMA foreign_key_check').all()).results, []);
  await roomCall('dev','agent_register',{room:'review',kind:'antigravity'});
  assert.equal((await roomCall('dev','check')).unread,1);
  assert.equal((await roomCall('dev','pd_run')).next,'resume');
  const teamPage = await runtime.dispatchFetch('http://polylinedb.test/ui/board?project=parser',
    {headers:{'cf-access-jwt-assertion':owner}});
  const beforeRetirement = await teamPage.text();
  const profilePage = await runtime.dispatchFetch('http://polylinedb.test/ui/board?project=parser&agent=dev',
    {headers:{'cf-access-jwt-assertion':owner}});
  const profile = await profilePage.text();
  assert.match(profile,/一緒に確認します/);
  assert.match(profile,/antigravity/);
  assert.match(beforeRetirement,/開発 \/ dev<\/b> · ブロック中 · 手順を確認したい/);
  await roomCall('dev','agent_register',{kind:'antigravity',room:'review',rename_to:'reviewer'});
  assert.equal((await roomCall('dev','pd_run')).next,'resume');
  const standbyNotices = await readFile(new URL('../migrations/standby-notices.sql',import.meta.url),'utf8');
  await database.prepare(standbyNotices.trim()).run();
  await roomCall('lead','inbox');
  await roomCall('dev','check',{task:'Waiting for review'});
  const missed = await roomCall('lead','send',{room:'review',mentions:['dev'],kind:'request',body:'Review feedback'});
  await database.prepare("UPDATE agent_tags SET last_check=1 WHERE name='reviewer'").run();
  await database.prepare('UPDATE room_messages SET sent_at=2 WHERE id=?').bind(missed.message).run();
  assert.deepEqual((await roomCall('lead','check',{at_break:true})).standby_attention,['reviewer']);
  assert.equal((await roomCall('lead','check',{at_break:true})).standby_attention,undefined);
  await roomCall('dev','inbox');
  const starts = await readFile(new URL('../migrations/request-starts.sql',import.meta.url),'utf8');
  await database.batch(starts.trim().split(/;\s*\n\s*\n/).map(sql=>database.prepare(sql)));
  await database.prepare('UPDATE room_messages SET sent_at=? WHERE id=?').bind(Date.now()-60000,missed.message).run();
  await roomCall('dev','request_update',{message:missed.message,state:'started',expected:Date.now()+60000});
  await roomCall('dev','request_update',{message:missed.message,state:'done'});
  const startWaits = record(record((await roomCall('lead','team_board',{full:true})).waits).recent);
  assert.equal(startWaits.recorded_starts,1);
  assert.ok(typeof startWaits.median_first_start_seconds==='number' && startWaits.median_first_start_seconds>=59);
  await roomCall('dev','check',{finished:true,standby:'手空き：次の依頼'});
  const openReview = await roomCall('lead','send',{room:'review',mentions:['dev'],kind:'request',body:'One last review'});
  await database.prepare("UPDATE agent_tags SET last_check=1 WHERE name='reviewer'").run();
  await database.prepare("UPDATE room_messages SET sent_at=1 WHERE id=?").bind(openReview.message).run();
  assert.deepEqual((await roomCall('lead','check',{at_break:true})).standby_attention,['reviewer']);
  assert.equal((await roomCall('lead','check',{at_break:true})).standby_attention,undefined);
  await roomCall("dev","team_retire",{member:"reviewer",reason:"Finished review",pending:'decline'});
  const summary = await roomCall('lead','check',{message:openReview.message});
  assert.equal(summary.seen,0);
  assert.equal(summary.declined,1);
  assert.deepEqual((await database.prepare('PRAGMA foreign_key_check').all()).results,[]);
  assert.equal((await roomCall("dev","pd_run")).next,"team_return");
  const afterRetirement = await runtime.dispatchFetch('http://polylinedb.test/ui/board?project=parser',
    {headers:{'cf-access-jwt-assertion':owner}});
  assert.doesNotMatch(await afterRetirement.text(),/手順を確認したい/);
  await roomCall("dev","team_return");
  await roomCall('lead','send',{room:'review',body:'A visible broadcast'});
  const roomPage = await runtime.dispatchFetch('http://polylinedb.test/ui/rooms?project=parser&room=review',
    {headers:{'cf-access-jwt-assertion':owner}});
  assert.equal(roomPage.status,200);
  assert.match(await roomPage.text(),/A visible broadcast/);
  assert.equal((await roomCall("dev","pd_run")).next,"confirm_role");
  await roomCall('lead','team_retire',{member:'lead',pause_role:'開発',successor:'reviewer',reason:'Quota'});
  await roomCall('dev','team_role_join',{role:'開発',relieve:'lead'});
  assert.equal(record((await roomCall('lead','pd_run')).paused).successor,'reviewer');
  assert.equal((await roomCall('dev','pd_run')).next,'resume');
  assert.deepEqual((await database.prepare('PRAGMA foreign_key_check').all()).results,[]);
  await roomCall('dev','team_role_update',{role:'開発',new_name:'Engineering',owner_words:'Use Engineering',approved_at:Date.now()});
  assert.equal((await roomCall('dev','team_role_join',{role:'開発'})).leader,'reviewer');
  const returns = await readFile(new URL('../migrations/department-returns.sql', import.meta.url), 'utf8');
  await database.batch(returns.trim().split(/;\s*\n\s*\n/).map(sql => database.prepare(sql)));
  await roomCall('dev','team_role_update',{role:'Engineering',new_name:'開発',owner_words:'Restore 開発',approved_at:Date.now()});
  await roomCall('dev','team_role_update',{role:'開発',new_name:'Engineering',owner_words:'Use Engineering again',approved_at:Date.now()});
  assert.equal(await database.prepare("SELECT count(*) AS n FROM department_rename_history WHERE project='parser'").first('n'),3);
  assert.equal((await roomCall('dev','team_role_join',{role:'開発'})).leader,'reviewer');
  await roomCall('dev','agent_register',{project:'source-board',room:'review',kind:'codex'});
  await http({op:'project_rename',from:'source-board',to:'shared-goal'});
  const moved = await roomCall('dev','check',{project:'source-board'});
  assert.deepEqual(moved.project_moved,{from:'source-board',to:'shared-goal'});
  assert.equal((await roomCall('dev','check',{project:'shared-goal'})).project_moved,undefined);
  assert.equal((await roomCall('dev','team_board',{project:'source-board'})).project,'shared-goal');
  const readyIssue = record((await http({ op: 'create', prefix: 'pd', request_id: crypto.randomUUID(), tool: 'compiler', project: 'gated', body: 'Ready work', labels: ['ready'] })).issue);
  const draftIssue = record((await http({ op: 'create', prefix: 'pd', request_id: crypto.randomUUID(), tool: 'compiler', project: 'gated', body: 'Draft' })).issue);
  assert.equal(record((await as(viewer, { op: 'show', id: readyIssue.id })).issue).body, 'Ready work');
  assert.equal(record((await as(viewer, { op: 'comment', id: readyIssue.id, body: 'Edit' }, 403)).error).code, 'read_only_actor');
  const gatedObservation = record((await as(codex, { op: 'claim_show', issue_id: readyIssue.id })).claim);
  const agentClaim = (issueId: unknown) => ({ op: 'claim_acquire', issue_id: issueId, incarnation: gatedObservation.store_incarnation, session_id: crypto.randomUUID(), request_id: crypto.randomUUID() });
  assert.equal(record((await as(viewer, agentClaim(readyIssue.id), 403)).error).code, 'read_only_actor');
  assert.equal(record((await as(codex, agentClaim(draftIssue.id), 409)).error).code, 'not_ready');
  assert.equal(record((await as(codex, { op: 'comment', id: readyIssue.id, body: 'Early' }, 409)).error).code, 'claim_required');
  assert.equal(record((await as(codex, agentClaim(readyIssue.id))).claim_receipt).actor, 'service:codex-token');
  await as(codex, { op: 'comment', id: readyIssue.id, body: 'Started' });
  assert.equal(record((await as(claude, { op: 'comment', id: readyIssue.id, body: 'Mine' }, 409)).error).code, 'claim_required');
  assert.deepEqual(await database.prepare('SELECT actor FROM issue_claims WHERE issue_id = ?').bind(readyIssue.id).first(), { actor: 'service:codex-token' });
  assert.deepEqual(await database.prepare('SELECT created_by FROM comments WHERE issue_id = ?').bind(readyIssue.id).all().then((result: { results: unknown[] }) => result.results),
    [{ created_by: 'service:codex-token' }]);
  const started = record((record(await as(codex, { op: 'show', id: readyIssue.id })).comments as unknown[])[0]);
  const editStarted = { op: 'comment_edit', id: readyIssue.id, comment_id: started.id, body: 'Started, with a plan', expected: started.version };
  assert.equal(record((await as(viewer, editStarted, 403)).error).code, 'read_only_actor');
  assert.deepEqual(record((await as(claude, editStarted, 403)).error).details, { id: readyIssue.id, comment_id: started.id });
  assert.equal(record((await http(editStarted, 403)).error).code, 'comment_author_required');
  const editedStarted = record((await as(codex, editStarted)).comment);
  assert.deepEqual([editedStarted.version, editedStarted.updated_by, editedStarted.body], [2, 'service:codex-token', 'Started, with a plan']);
  assert.equal(record((await as(codex, editStarted, 409)).error).code, 'comment_conflict');
  assert.deepEqual(await database.prepare("SELECT actor FROM change_events WHERE kind = 'comment_edited'").all().then((result: { results: unknown[] }) => result.results), [{ actor: 'service:codex-token' }]);
  // A handle is attribution: the owner speaks as builder on the draft, and Claude, an agent with no claim there, stars it as tester.
  const planPost = record((await http({ op: 'comment', id: draftIssue.id, body: 'Plan ready', handle: 'builder', via: 'claude-code cloud' })).comment);
  assert.deepEqual([planPost.created_by, planPost.handle, planPost.via, planPost.reply_to], ['access:owner', 'builder', 'claude-code cloud', null]);
  assert.equal(record((await http({ op: 'comment', id: draftIssue.id, body: 'Elsewhere', reply_to: started.id }, 404)).error).code, 'reply_target_not_found');
  const starPost = { op: 'star', id: draftIssue.id, comment_id: planPost.id, handle: 'tester' };
  assert.equal(record((await as(viewer, starPost, 403)).error).code, 'read_only_actor');
  assert.equal((await as(claude, starPost)).outcome, 'added');
  assert.equal((await as(claude, starPost)).outcome, 'already_present');
  assert.deepEqual(record((await as(codex, { ...starPost, op: 'unstar' }, 403)).error).details, { id: draftIssue.id, comment_id: planPost.id, starrer: 'tester' });
  const listedPosts = (await as(viewer, { op: 'posts', project: 'gated', min_stars: 1 })).posts as unknown[];
  assert.deepEqual(listedPosts.map(entry => [record(entry).id, record(entry).stars, record(entry).starrers]), [[planPost.id, 1, ['tester']]]);
  assert.equal((await as(claude, { ...starPost, op: 'unstar' })).outcome, 'removed');
  assert.equal((await as(claude, { ...starPost, op: 'unstar' })).outcome, 'already_absent');
  assert.deepEqual(await database.prepare("SELECT kind, actor FROM change_events WHERE kind IN ('starred', 'unstarred') ORDER BY seq").all().then((result: { results: unknown[] }) => result.results),
    [{ kind: 'starred', actor: 'service:claude-token' }, { kind: 'unstarred', actor: 'service:claude-token' }]);
  const home = await runtime.dispatchFetch('http://polylinedb.test/ui?project=parser',{redirect:'manual',headers:{'cf-access-jwt-assertion':viewer}});
  assert.equal(home.status,302);
  assert.equal(home.headers.get('location'),'/ui/board?project=parser');
  const outcomes = await runtime.dispatchFetch("http://polylinedb.test/ui/today",{headers:{"cf-access-jwt-assertion":viewer}});
  assert.equal(outcomes.status,200);
  const summaryHtml = await outcomes.text();
  assert.match(summaryHtml,/class="outcomes"/);
  assert.doesNotMatch(summaryHtml,/class="owner-items"|Waiting for you/);
  const view =(token: string | null, method = 'GET') => runtime.dispatchFetch('http://polylinedb.test/ui/today?tasks=1', {
    method, headers: token === null ? {} : { 'cf-access-jwt-assertion': token },
  });
  await database.prepare('UPDATE issues SET status = ?, labels_json = ?, updated_at = ?, updated_by = ? WHERE id = ?')
    .bind('closed', '[]', '2026-10-03T10:30:00.000Z', 'service:codex-token', readyIssue.id).run();
  await database.prepare('UPDATE issues SET labels_json = ?, updated_at = ? WHERE id = ?')
    .bind('["main-wait"]', '2026-10-04T00:00:00.000Z', draftIssue.id).run();
  await database.prepare("UPDATE issues SET updated_at = ? WHERE tool = 'compiler' AND project IN ('parser', 'other')").bind('2026-10-02T00:00:00.000Z').run();
  await database.prepare('UPDATE issues SET labels_json = ? WHERE id = ?').bind('["owner-action"]', id).run();
  assert.equal((await view(null)).status, 401);
  assert.equal((await view(viewer, 'POST')).status, 405);
  const pageMinute = Math.floor(Date.now()/60_000);
  const page = await view(viewer);
  assert.equal(page.status, 200);
  assert.equal(page.headers.get('content-type'), 'text/html; charset=utf-8');
  assert.match(page.headers.get('server-timing') ?? '', /^worker;dur=\d+\.\d$/);
  assert.equal(page.headers.get('cache-control'), 'private, no-cache');
  let etag = page.headers.get('etag');
  assert.match(etag ?? '', /^"[0-9a-f]{32}"$/);
  const html = await page.text();
  const rulesBody = html.match(/<script type="speculationrules">([\s\S]*?)<\/script>/)?.[1];
  assert.equal(html.match(/<script\b/g)?.length, 2);
  assert.equal(typeof rulesBody, 'string');
  assert.deepEqual(JSON.parse(rulesBody ?? ''), {
    prefetch: [{ source: 'document', where: { or: [{ href_matches: '/ui' }, { href_matches: '/ui/*' }] }, eagerness: 'moderate', referrer_policy: 'no-referrer' }],
  });
  const rulesHash = createHash('sha256').update(rulesBody ?? '').digest('base64');
  // The policy also allows the one fixed page script, which every /ui page carries.
  const scriptHash = createHash('sha256').update(pageScript).digest('base64');
  assert.ok(html.includes(`<script>${pageScript}</script>`));
  assert.equal(page.headers.get('content-security-policy'), `default-src 'none'; script-src 'sha256-${rulesHash}' 'sha256-${scriptHash}'; connect-src 'self'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`);
  assert.equal(page.headers.get('cache-control')?.includes('public'), false);
  assert.match(html, /@media \(prefers-reduced-motion:no-preference\)\{\s*@view-transition\{navigation:auto\}/);
  const revalidate = () => runtime.dispatchFetch('http://polylinedb.test/ui/today?tasks=1', { headers: { 'cf-access-jwt-assertion': viewer, 'if-none-match': `W/${etag}` } });
  let revalidated = await revalidate();
  // The page clock advances once a minute. A changed page deserves a new
  // validator, then the next request must still return an empty 304.
  if (revalidated.status === 200 && Math.floor(Date.now()/60_000) > pageMinute) {
    const next = revalidated.headers.get('etag');
    assert.match(next ?? '', /^"[0-9a-f]{32}"$/);
    assert.notEqual(next, etag);
    assert.notEqual(await revalidated.text(), html);
    etag = next;
    revalidated = await revalidate();
  }
  assert.equal(revalidated.status, 304);
  assert.equal(await revalidated.text(), '');
  assert.equal(revalidated.headers.get('etag'), etag);
  assert.equal(revalidated.headers.get('content-security-policy'), page.headers.get('content-security-policy'));
  const anonymousRevalidation = await runtime.dispatchFetch('http://polylinedb.test/ui', { headers: { 'if-none-match': `${etag}` } });
  assert.equal(anonymousRevalidation.status, 401);
  assert.equal(anonymousRevalidation.headers.get('etag'), null);
  const anonymousBody = await anonymousRevalidation.text();
  assert.equal(anonymousBody.includes(`${draftIssue.id}`), false);
  assert.equal(anonymousBody.includes('speculationrules'), false);
  const lane = (heading: string) => html.slice(html.indexOf(`>${heading}</h2>`), html.indexOf('</section>', html.indexOf(`>${heading}</h2>`)));
  assert.ok(lane('Landing').includes(`href="/ui/i/${draftIssue.id}"`));
  assert.ok(lane('You').includes(`href="/ui/i/${id}"`));
  assert.match(lane('You'), /waiting under 1 min/);
  assert.ok(!html.includes('Recently closed'));
  // The issue Codex holds is on the Agents lane with the holder's latest note quoted.
  assert.ok(lane('Agents').includes(`href="/ui/i/${readyIssue.id}"`));
  assert.ok(lane('Agents').includes('<b>Codex</b>'));
  assert.ok(lane('Agents').includes('“Started, with a plan”'));
  const gatedPage = await runtime.dispatchFetch('http://polylinedb.test/ui/p/compiler/gated', { headers: { 'cf-access-jwt-assertion': viewer } });
  assert.equal(gatedPage.status, 200);
  const gatedHtml = await gatedPage.text();
  assert.ok(gatedHtml.includes('Recently closed'));
  assert.ok(gatedHtml.includes(`href="/ui/i/${readyIssue.id}"`));
  assert.ok(gatedHtml.includes('updated <time datetime="2026-10-03T10:30:00.000Z">2026-10-03 19:30 JST</time> by Codex'));
  const projectsHtml = await (await runtime.dispatchFetch('http://polylinedb.test/ui/projects', { headers: { 'cf-access-jwt-assertion': viewer } })).text();
  assert.deepEqual([...projectsHtml.matchAll(/class="title" href="(\/ui\/projects\/[^"]+)"/g)].map(match => match[1]), ['/ui/projects/gated', '/ui/projects/other', '/ui/projects/parser']);
  assert.ok(projectsHtml.includes('Last issue update: <time datetime="2026-10-04T00:00:00.000Z">2026-10-04 09:00 JST</time>'));
  const projectPage = await runtime.dispatchFetch('http://polylinedb.test/ui/projects/parser', { headers: { 'cf-access-jwt-assertion': viewer } });
  assert.equal(projectPage.status, 200);
  const projectHtml = await projectPage.text();
  assert.ok(projectHtml.includes(`${id}`));
  assert.ok(!projectHtml.includes(`${draftIssue.id}`));
  // The owner stars the builder post from the Posts page form on D1, and the page shows the star and returns to the post.
  const uiForm = (path: string, fields: Record<string, string>) => runtime.dispatchFetch(`http://polylinedb.test${path}`, { method: 'POST', redirect: 'manual',
    headers: { 'cf-access-jwt-assertion': owner, 'content-type': 'application/x-www-form-urlencoded', origin: 'http://polylinedb.test' }, body: new URLSearchParams(fields).toString() });
  const postsPath = '/ui/posts?project=gated';
  const postsPage = async () => (await runtime.dispatchFetch(`http://polylinedb.test${postsPath}`, { headers: { 'cf-access-jwt-assertion': owner } })).text();
  assert.ok((await postsPage()).includes('<b>builder</b><span>via claude-code cloud</span>'));
  const allPosts = await (await runtime.dispatchFetch('http://polylinedb.test/ui/posts', { headers: { 'cf-access-jwt-assertion': owner } })).text();
  assert.ok(allPosts.includes(`<b>builder</b><span>via claude-code cloud</span><a class="mono" href="/ui/i/${draftIssue.id}">${draftIssue.id}</a><span>gated</span>`), 'every project, with the project named');
  const uiStar = await uiForm(`/ui/i/${draftIssue.id}/star`, { return: `${postsPath}#p-${planPost.id}`, comment: String(planPost.id), star: 'add' });
  assert.equal(uiStar.status, 303);
  assert.equal(uiStar.headers.get('location'), `${postsPath}#p-${planPost.id}`);
  assert.ok((await postsPage()).includes('<span>1 star</span><span>access:owner</span>'));
  assert.equal((await uiForm(`/ui/i/${draftIssue.id}/star`, { return: postsPath, comment: String(planPost.id), star: 'remove' })).status, 303);
  assert.ok((await postsPage()).includes('<span>0 stars</span>'));
  const beforeDispatch = await database.prepare('SELECT status, body, tool_v, project_v, body_v, status_v, type_v, priority_v, labels_v FROM issues WHERE id = ?').bind(id).first();
  const egressBefore = jwksRequests.length;
  const dispatched = await runtime.dispatchFetch(`http://polylinedb.test/ui/i/${id}/dispatch`, {
    method: 'POST',
    headers: { 'cf-access-jwt-assertion': owner, 'content-type': 'application/x-www-form-urlencoded', origin: 'http://polylinedb.test' },
    body: '',
  });
  assert.equal(dispatched.status, 503);
  assert.equal(dispatched.headers.get('content-type'), 'text/html; charset=utf-8');
  const dispatchedHtml = await dispatched.text();
  assert.ok(dispatchedHtml.includes('Dispatch is not set up.'));
  assert.equal(dispatchedHtml.includes('https://'), false);
  assert.equal(jwksRequests.length, egressBefore);
  assert.deepEqual(await database.prepare('SELECT status, body, tool_v, project_v, body_v, status_v, type_v, priority_v, labels_v FROM issues WHERE id = ?').bind(id).first(), beforeDispatch);
  // The first fetch ended with its client, and the second served everybody after it.
  assert.deepEqual(jwksRequests, Array(2).fill(`${issuer}/cdn-cgi/access/certs`));
  // Claude, an agent with no claim anywhere, posts to the gated project's timeline, which the first post creates closed.
  const lesson = record((await as(claude, { op: 'post', project: 'gated', body: 'A lesson with no issue', handle: 'scout', via: 'claude-code cloud' })).comment);
  assert.deepEqual([lesson.created_by, lesson.handle, lesson.via], ['service:claude-token', 'scout', 'claude-code cloud']);
  assert.deepEqual(await database.prepare('SELECT status, type, labels_json, project FROM issues WHERE id = ?').bind(lesson.issue_id).first(),
    { status: 'closed', type: 'chore', labels_json: '["timeline"]', project: 'gated' });
  assert.equal(record((await as(codex, { op: 'post', project: 'gated', body: 'Same timeline', handle: 'builder' })).comment).issue_id, lesson.issue_id);
  assert.equal(record((await as(viewer, { op: 'post', project: 'gated', body: 'Read only', handle: 'builder' }, 403)).error).code, 'read_only_actor');
  // Only the S3 upload transport is substituted. Exercise the actual R2
  // binding and D1 using separate writer, reader and agent credentials.
  const bucket = await runtime.getR2Bucket('IMAGES') as unknown as { put(key:string, bytes:Buffer|string): Promise<unknown> };
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
  const reservation = await rpc('tools/call',{name:'image_reserve',arguments:{
    issue_id:id,mime:'image/png',size:png.length,sha256:createHash('sha256').update(png).digest('hex'),
  }},codex);
  assert.equal(reservation.isError,false);
  const imageId = record(reservation.structuredContent).id;
  assert.equal(typeof imageId,'string');
  await bucket.put('incoming/'+imageId,png);
  const finish = () => rpc('tools/call',{name:'image_complete',arguments:{id:imageId}},codex);
  const confirmed = await finish();
  assert.equal(confirmed.isError,false);
  await bucket.put('incoming/'+imageId,'changed');
  assert.deepEqual(await finish(),confirmed);
  const attachment = await rpc('tools/call',{name:'image_get',arguments:{id:imageId}},claude);
  assert.deepEqual(attachment.content,[{type:'image',mimeType:'image/png',data:png.toString('base64')}]);
  const imageUrl = 'http://polylinedb.test/ui/images/'+imageId;
  assert.equal((await runtime.dispatchFetch(imageUrl)).status,401);
  const imageHeaders = {'cf-access-jwt-assertion':viewer};
  const preview = await runtime.dispatchFetch(imageUrl,{headers:imageHeaders});
  assert.deepEqual(Buffer.from(await preview.arrayBuffer()),png);
  const issueHtml = await runtime.dispatchFetch('http://polylinedb.test/ui/i/'+id,{headers:imageHeaders});
  assert.ok((await issueHtml.text()).includes('/ui/images/'+imageId));
  const trial = await runTeamTrial({
    forward: async (path, body) => { const response = await post(path, JSON.parse(body)); return { status: response.status, text: await response.text() }; },
    query: async (sql, ...params) => (await database.prepare(sql).bind(...params).all()).results,
  });
  process.stdout.write(JSON.stringify({ result: 'pass', team_trial: trial, runtime: 'local workerd', artifact: bundleUrl.pathname,
    sha256: createHash('sha256').update(bundle).digest('hex'), checks: [
      'real JWT verification', 'missing and invalid credentials rejected', 'HTTP create', 'MCP initialize and show',
      'MCP update', 'HTTP and MCP stale conflicts', 'change feed paging and incarnation_mismatch',
      'wait returns a matching comment within 2 seconds and a timeout writes nothing', 'memory writes record no change event',
      'D1 atomicity and persisted audit identity', 'JWKS cache',
      'memory MCP creation and context', 'memory HTTP update', 'memory scope and stale deletion', 'memory deleted-create replay',
      'MCP and HTTP prerequisite mutations and worklists', 'immutable graph retry and same-batch conflict', 'blocked close and attributed force comment',
      'claim tool schemas and metadata', 'claim HTTP/MCP history and replay', 'claim status and force fencing',
      'read-only roster actor', 'per-token agent actors behind the ready and claim gates', 'author-only comment edit with a conflict and a comment_edited event', 'a post with a persona, a same-issue reply rule, and claimless idempotent stars with one event per change', 'a claimless post to a project timeline', 'read-only /ui page',
      'projects by latest update', '/ui Server-Timing', '/ui ETag revalidation behind Access',
      'Waiting on you lists an owner-action issue with a store-clock age',
      '/ui speculation rules prefetch behind a CSP hash', '/ui cross-document view transition',
      'dispatch without secrets makes no egress', 'R2 image handoff and authenticated issue preview',
      'a team of pd command and MCP clients hands work over, back, and to replacements that share no conversation',
    ], productionOAuth: 'not verified' }) + '\n');
} finally { await runtime.dispose(); }
