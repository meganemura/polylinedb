/** Exercises cloud operations with real SQLite and signed assertions. Production Access policy remains a live test. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { storageOf } from 'solarsql/node';
import { createAccessVerifier } from "../src/service/access.ts";
import { handleRequest } from "../src/service/index.ts";
import { SCHEMA_SQL } from "../src/records/persistence/schema.ts";
import { createServer } from 'node:http';
import { once } from 'node:events';
import { executeCloudOperation } from '../src/cloud-client/cloud-operations.ts';
import { parseOperation } from "../src/records/index.ts"; import { PolylinedbError } from "../src/records/store/errors.ts";

const pair = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048,
  publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
const publicKey = await crypto.subtle.exportKey('jwk', pair.publicKey);
const issuer = 'https://polylinedb-test.cloudflareaccess.com';
const authenticate = createAccessVerifier(async () => Response.json({ keys: [{ ...publicKey, kid: 'test', alg: 'RS256', use: 'sig' }] }));

async function assertion(): Promise<string> {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const encoded = `${encode({ alg: 'RS256', kid: 'test' })}.${encode({ iss: issuer, aud: ['polylinedb-test'],
    sub: 'owner', exp: Math.floor(Date.now() / 1000) + 300 })}`;
  const signature = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', pair.privateKey, new TextEncoder().encode(encoded));
  return `${encoded}.${Buffer.from(signature).toString('base64url')}`;
}

function fixture() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(SCHEMA_SQL);
  const storage = storageOf(sqlite);
  const prepare = (sql: string) => {
    const make = (params: (string | number | null)[]) => ({
      sql, params,
      bind: (...values: (string | number | null)[]) => make(values),
      all: async () => ({ success: true, results: storage.sql.exec(sql, ...params).toArray() }),
    });
    return make([]);
  };
  const DB = {
    prepare,
    async batch(statements: ReturnType<typeof prepare>[]) {
      sqlite.exec('BEGIN IMMEDIATE');
      try {
        const results = statements.map(({ sql, params }) => ({ success: true, results: storage.sql.exec(sql, ...params).toArray() }));
        sqlite.exec('COMMIT');
        return results;
      } catch (error) { sqlite.exec('ROLLBACK'); throw error; }
    },
  };
  const env = { DB, ACCESS_TEAM_DOMAIN: 'polylinedb-test.cloudflareaccess.com', ACCESS_AUD: 'polylinedb-test',
    ACCESS_ACTORS: '["access:owner"]', ALLOWED_ORIGINS: '["https://client.example"]' };
  return { sqlite, env };
}

test('cloud transport runs every operation against signed Worker requests through a real loopback server', async () => {
  const { sqlite, env } = fixture();
  const token = await assertion();
  const dispatched: unknown[] = [];
  const server = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString();
    dispatched.push(JSON.parse(body));
    assert.equal(request.headers.authorization, 'Bearer synthetic-secret');
    const output = await handleRequest(new Request('https://issues.example/v1/operations', {
      method: 'POST', headers: { 'content-type': 'application/json', 'cf-access-jwt-assertion': token }, body,
    }), env, authenticate);
    response.writeHead(output.status, Object.fromEntries(output.headers));
    response.end(await output.text());
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const transport: typeof fetch = (url, options) => {
    assert.equal(String(url), 'https://issues.example/v1/operations');
    assert.equal(options?.redirect, 'error');
    return fetch(`http://127.0.0.1:${address.port}/v1/operations`, options);
  };
  const run = (value: unknown) => executeCloudOperation({ origin: 'https://issues.example', operation: parseOperation(value), authorize: async () => 'synthetic-secret', fetch: transport });
  try {
    assert.deepEqual(await run({ op: 'actor' }), { actor: 'access:owner' });
    const create = { op: 'create', prefix: 'pd', request_id: crypto.randomUUID(), tool: 'test', project: 'cloud', body: 'sample' };
    const created = await run(create);
    assert.ok('issue' in created);
    assert.equal(created.issue.created_by, 'access:owner');
    for (const damaged of [
      { issue: { ...created.issue, versions: {} } },
      { issue: { ...created.issue, priority: undefined } },
      { issue: { ...created.issue, labels: ['duplicate', 'duplicate'] } },
      { issue: { ...created.issue, versions: { ...created.issue.versions, body: '1' } } },
    ]) {
      await assert.rejects(executeCloudOperation({ origin: 'https://issues.example', operation: parseOperation(create),
        authorize: async () => 'secret', fetch: async () => Response.json(damaged) }), {
        code: 'cloud_invalid_response', details: { request_id: create.request_id },
      });
    }
    assert.deepEqual(await run(create), created);
    const id = created.issue.id;
    await run({ op: 'comment', id, body: 'confirmed' });
    const shown = await run({ op: 'show', id });
    assert.ok('comments' in shown);
    assert.equal(shown.comments.length, 1);
    await run({ op: 'update', id, changes: [{ field: 'body', expected: 1, value: 'edited' }] });
    const beforeConflict = dispatched.length;
    await assert.rejects(run({ op: 'update', id, changes: [{ field: 'body', expected: 1, value: 'stale' }] }), error => {
      assert.ok(error instanceof PolylinedbError);
      assert.equal(error.code, 'conflict');
      assert.ok(typeof error.details === 'object' && error.details !== null && 'fields' in error.details);
      assert.deepEqual(error.details.fields, [{ field: 'body', expected: 1, actual: 2, current: 'edited' }]);
      return true;
    });
    assert.equal(dispatched.length, beforeConflict + 1);
    await run({ op: 'close', id, expected: 1 });
    await run({ op: 'reopen', id, expected: 2 });
    for (const op of ['list', 'search']) {
      const listed = await run({ op, project: 'cloud', ...(op === 'search' ? { query: 'edited' } : {}) });
      assert.ok('issues' in listed);
      assert.equal(listed.issues.length, 1);
      assert.equal(listed.next_cursor, null);
    }
    const located = await run({ op: 'search', project: 'cloud', query: 'confirmed', with_matches: true });
    assert.ok('matches' in located);
    assert.deepEqual(located.matches, [{ issue_id: id, location: 'comment', comment_id: shown.comments[0]?.id, excerpt: 'confirmed' }]);
    const located_page = { issues: located.issues, next_cursor: null };
    for (const [operation, damaged] of [
      [{ op: 'search', query: 'confirmed', with_matches: true }, located_page],
      [{ op: 'search', query: 'confirmed', with_matches: true }, { ...located_page, matches: [{ issue_id: 'pd-999', location: 'body', excerpt: 'confirmed' }] }],
      [{ op: 'search', query: 'confirmed', with_matches: true }, { ...located_page, matches: [{ issue_id: id, location: 'body', excerpt: 'line\nfeed' }] }],
      [{ op: 'search', query: 'confirmed', with_matches: true }, { ...located_page, matches: [{ issue_id: id, location: 'comment', excerpt: 'confirmed' }] }],
      [{ op: 'search', query: 'confirmed', with_matches: true }, { ...located_page, matches: [{ issue_id: id, location: 'title', excerpt: 'confirmed' }] }],
    ]) {
      await assert.rejects(executeCloudOperation({ origin: 'https://issues.example', operation: parseOperation(operation),
        authorize: async () => 'secret', fetch: async () => Response.json(damaged) }), { code: 'cloud_invalid_response' });
    }
    // A Worker may send fields the request did not ask for; the decoder drops them (see `known`).
    const unrequested = await executeCloudOperation({ origin: 'https://issues.example', operation: parseOperation({ op: 'search', query: 'confirmed' }),
      authorize: async () => 'secret', fetch: async () => Response.json({ ...located_page, matches: [] }) });
    assert.deepEqual(Object.keys(unrequested).sort(), ['issues', 'next_cursor']);
    await assert.rejects(run({ op: 'show', id: 'pd-999' }), { code: 'not_found', details: { id: 'pd-999' } });
    const inspection = await run({ op: 'claim_show', issue_id: id }); assert.ok('claim' in inspection);
    const claimCommand = { op: 'claim_acquire', issue_id: id, incarnation: inspection.claim.store_incarnation, session_id: crypto.randomUUID(), request_id: crypto.randomUUID(), agent_label: 'Codex' };
    const owner = await run(claimCommand); assert.ok('claim_receipt' in owner);
    const compact = await run({ op: "list", view: "brief", claimed: true });
    assert.ok("issues" in compact);
    const first = compact.issues[0];
    assert.ok("title" in first);
    assert.equal(first.title, "edited");
    assert.equal(first.claim_holder, "Codex");
    assert.deepEqual(await run({ op: "search", query: "confirmed", count_only: true }),
      { counts: [{ status: first.status, priority: first.priority, count: 1 }] });
    for (const [input, damaged] of [
      [{ view: "brief" }, { ...compact, issues: [{ ...first, title: "界".repeat(41) }] }],
      [{ view: "brief" }, { ...compact, issues: [{ ...first, claim_holder: undefined }] }],
      [{ count_only: true }, { counts: [{ status: "open", priority: 1, count: 0 }] }],
    ]) {
      await assert.rejects(executeCloudOperation({ origin: "https://issues.example", operation: parseOperation({ op: "list", ...input }),
        authorize: async () => "secret", fetch: async () => Response.json(damaged) }), { code: "cloud_invalid_response" });
    }
    const claim_proof = { issue_id: id, incarnation: owner.claim_receipt.incarnation, session_id: owner.claim_receipt.session_id, generation: owner.claim_receipt.generation };
    await assert.rejects(run({ op: 'close', id, expected: 3, force: true, reason: 'Exception' }), { code: 'claim_required' });
    await run({ op: 'close', id, expected: 3, claim_proof });
    await run({ op: 'claim_renew', claim_proof, expected_revision: 1, request_id: crypto.randomUUID(), ttl: 30 });
    assert.deepEqual(await run(claimCommand), owner);
    await assert.rejects(run({ ...claimCommand, session_id: crypto.randomUUID() }), { code: 'claim_request_conflict' });
    await run({ op: 'claim_release', claim_proof, expected_revision: 2, request_id: crypto.randomUUID() });
    const history = await run({ op: 'claim_list', project: 'cloud' }); assert.ok('claims' in history); assert.equal(history.claims[0]?.state, 'released');

    const put = { op: 'role_put', project: 'cloud', slug: 'lead', title: 'Project lead', charter: 'Keep the plan current.', request_id: crypto.randomUUID() };
    const role = await run(put); assert.ok('role' in role); assert.equal(role.role.version, 1);
    assert.deepEqual(await run(put), role);
    const session = crypto.randomUUID();
    const held = await run({ op: 'role_hold', project: 'cloud', slug: 'lead', session_id: session, agent_label: 'Codex', request_id: crypto.randomUUID() });
    assert.ok('hold' in held);
    const hold_proof = { project: 'cloud', slug: 'lead', hold_id: held.hold.hold_id, session_id: session };
    const said = await run({ op: 'role_report', hold_proof, kind: 'waiting', text: 'Waiting on the integrator', waiting_on: 'integrator', request_id: crypto.randomUUID() });
    assert.ok('hold' in said); assert.equal(said.hold.report?.waiting_on, 'integrator');
    const detail = await run({ op: 'role_show', project: 'cloud', slug: 'lead' });
    assert.ok('history' in detail);
    assert.deepEqual([detail.holder?.agent_label, detail.history.length, detail.next_cursor, detail.owned, detail.owned_more], ['Codex', 1, null, [], 0]);
    const team = await run({ op: 'role_list', project: 'cloud' });
    assert.ok('team' in team);
    assert.deepEqual(team.team.roles.map(row => [row.slug, row.state]), [['lead', 'waiting']]);
    assert.equal(team.team.attention.waiting, 1);
    const ended = await run({ op: 'role_leave', hold_proof, reason: 'The turn ended', request_id: crypto.randomUUID() });
    assert.ok('hold' in ended); assert.equal(ended.hold.end_reason, 'The turn ended');
    for (const damaged of [
      { role: { ...role.role, version: '1' } },
      { role: { ...role.role, slug: 'Lead' } },
      { hold: { ...held.hold, report: { kind: 'sleeping', text: 'x', waiting_on: null, next_wake_at: null, at: 1 } } },
      { team: { ...team.team, roles: [{ ...team.team.roles[0], state: 'busy' }] } },
    ]) {
      await assert.rejects(executeCloudOperation({ origin: 'https://issues.example', operation: parseOperation('role' in damaged ? put : 'team' in damaged ? { op: 'role_list', project: 'cloud' } : { op: 'role_leave', hold_proof, reason: 'x', request_id: crypto.randomUUID() }),
        authorize: async () => 'secret', fetch: async () => Response.json(damaged) }), { code: 'cloud_invalid_response' });
    }
    // A team refusal keeps its code and what it names, so an agent on the cloud can act on it.
    const work = await run({ op: 'create', prefix: 'pd', tool: 'cloud', project: 'cloud', body: 'Shared work', labels: ['ready'], request_id: crypto.randomUUID() });
    assert.ok('issue' in work);
    const begin = { op: 'team_start', project: 'cloud', target: work.issue.id };
    await run({ ...begin, session_id: session, request_id: crypto.randomUUID() });
    const teamRefused = async (command: Record<string, unknown>, code: string) => {
      let refusal: unknown;
      await assert.rejects(run({ project: 'cloud', session_id: crypto.randomUUID(), request_id: crypto.randomUUID(), ...command }), error => { refusal = error; return (error as PolylinedbError).code === code; }, code);
      return (refusal as PolylinedbError).details as Record<string, any>;
    };
    assert.equal((await teamRefused(begin, 'claim_conflict')).current_holder.session_id, session);
    await teamRefused({ op: 'team_update', work_id: work.issue.id, note: 'x' }, 'claim_required');
    const sent: any = await run({ op: 'team_ask', project: 'cloud', to_role: 'lead', work_id: work.issue.id, body: 'q', session_id: session, request_id: crypto.randomUUID() });
    await run({ op: 'team_done', project: 'cloud', target: sent.request.id, role: 'lead', result: 'a', session_id: crypto.randomUUID(), request_id: crypto.randomUUID() });
    assert.ok(await teamRefused({ op: 'team_done', target: sent.request.id, role: 'lead', result: 'b' }, 'request_closed'));
    // An unknown outcome names the request, so the caller can send the same one again.
    const uncertain = crypto.randomUUID();
    await assert.rejects(executeCloudOperation({ origin: 'https://issues.example', operation: parseOperation({ op: 'team_update', project: 'cloud', work_id: work.issue.id, note: 'x', session_id: session, request_id: uncertain }),
      authorize: async () => 'secret', fetch: async () => { throw new Error('connection reset'); } }), { code: 'cloud_unavailable', details: { request_id: uncertain } });
    // A Worker that predates roles refuses the op by name; the client says what to do rather than passing that on.
    await assert.rejects(executeCloudOperation({ origin: 'https://issues.example', operation: parseOperation({ op: 'role_list', project: 'cloud' }),
      authorize: async () => 'secret',
      fetch: async () => Response.json({ error: { code: 'invalid_input', message: 'op must be one of actor, create, show' } }, { status: 400 }) }),
    { code: 'invalid_input', message: 'The cloud Worker does not support roles. Deploy a newer Worker to use them.' });
  } finally { server.close(); await once(server, 'close'); sqlite.close(); }
});

test('request timeout aborts the single dispatched request', async context => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  let calls = 0;
  const pending = executeCloudOperation({ origin: 'https://issues.example', operation: { op: 'comment', id: 'pd-1', body: 'x' },
    authorize: async () => 'secret', fetch: async (_url, options) => {
      calls++;
      return new Promise((_resolve, reject) => options?.signal?.addEventListener('abort', () => reject(new Error('secret')), { once: true }));
    } });
  const rejected = assert.rejects(pending, { code: 'cloud_unavailable' });
  await Promise.resolve();
  context.mock.timers.tick(30_000);
  await rejected;
  assert.equal(calls, 1);
});

test('body timeout rejects complete JSON when the response stream never closes', async context => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  let cancelled = false;
  let reading: () => void = () => {};
  const started = new Promise<void>(resolve => { reading = resolve; });
  const body = new ReadableStream<Uint8Array>({
    start(controller) { controller.enqueue(new TextEncoder().encode('{"actor":"access:owner"}')); },
    pull() { reading(); },
    cancel() { cancelled = true; },
  });
  const pending = executeCloudOperation({ origin: 'https://issues.example', operation: { op: 'actor' }, authorize: async () => 'secret',
    fetch: async () => new Response(body, { headers: { 'content-type': 'application/json' } }) });
  const rejected = assert.rejects(pending, { code: 'cloud_unavailable' });
  await started;
  context.mock.timers.tick(30_000);
  await rejected;
  assert.equal(cancelled, true);
});

test('early response rejection cancels the body without waiting for cancellation completion', async () => {
  const responses: ResponseInit[] = [{ status: 401 }, { status: 403 }, { headers: { 'content-type': 'text/html' } },
    { headers: { 'content-type': 'application/json', 'content-length': String(8 * 1024 * 1024 + 1) } }];
  for (const options of responses) {
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({ cancel() { cancelled = true; return new Promise<void>(() => {}); } });
    await assert.rejects(executeCloudOperation({ origin: 'https://issues.example', operation: { op: 'actor' }, authorize: async () => 'secret',
      fetch: async () => new Response(body, options) }));
    assert.equal(cancelled, true);
  }
});

test('real HTTP redirects do not forward authentication to another route', async () => {
  let requests = 0;
  const server = createServer((_request, response) => {
    requests++;
    response.writeHead(302, { location: '/login' });
    response.end('<html>secret</html>');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  try {
    await assert.rejects(executeCloudOperation({ origin: 'https://issues.example', operation: { op: 'actor' }, authorize: async () => 'secret',
      fetch: (_url, options) => fetch(`http://127.0.0.1:${address.port}/v1/operations`, options) }), { code: 'cloud_unavailable' });
    assert.equal(requests, 1);
  } finally { server.close(); await once(server, 'close'); }
});

test('transport never retries and keeps create request IDs available after uncertain failures', async () => {
  for (const value of [{ op: 'comment', id: 'pd-1', body: 'x' }, { op: 'create', prefix: 'pd', request_id: crypto.randomUUID(), tool: 'x', project: 'x', body: 'x' }]) {
    const operation = parseOperation(value);
    let calls = 0;
    await assert.rejects(executeCloudOperation({ origin: 'https://issues.example', operation, authorize: async () => 'secret', fetch: async () => {
      calls++; throw new Error('secret HTML');
    } }), error => {
      assert.ok(error instanceof PolylinedbError);
      assert.equal(error.code, 'cloud_unavailable');
      assert.ok(!error.message.includes('secret'));
      if (operation.op === 'create') assert.deepEqual(error.details, { request_id: operation.request_id });
      return true;
    });
    assert.equal(calls, 1);
  }
});
test('claim cloud decoding rejects malformed authority, state and receipt variants and retains uncertain UUIDs', async () => {
  const { sqlite, env } = fixture(); const token = await assertion();
  const run = (value: unknown) => executeCloudOperation({ origin: 'https://issues.example', operation: parseOperation(value), authorize: async () => 'synthetic', fetch: async (_url, options) => handleRequest(new Request('https://issues.example/v1/operations', { ...options, headers: { 'content-type': 'application/json', 'cf-access-jwt-assertion': token } }), env, authenticate) });
  try {
    const created = await run({ op: 'create', prefix: 'pd', request_id: crypto.randomUUID(), tool: 'test', project: 'cloud', body: 'Claim' }); assert.ok('issue' in created);
    const inspection = await run({ op: 'claim_show', issue_id: created.issue.id }); assert.ok('claim' in inspection);
    const acquire = parseOperation({ op: 'claim_acquire', issue_id: created.issue.id, incarnation: inspection.claim.store_incarnation, session_id: crypto.randomUUID(), request_id: crypto.randomUUID(), agent_label: 'Codex' });
    if (acquire.op !== 'claim_acquire') throw new Error('Invalid acquire');
    const accepted = await run(acquire); assert.ok('claim_receipt' in accepted); const receipt = accepted.claim_receipt;
    for (const change of [{ issue_id: 'pd-999' }, { incarnation: 'f'.repeat(32) }, { session_id: crypto.randomUUID() }, { generation: 0 }, { revision: Number.MAX_SAFE_INTEGER + 1 }, { agent_label: 'Other' }, { agent_label: 'あ'.repeat(22) }, { expires_at: receipt.expires_at + 1 }, { acquired_at: receipt.acquired_at + 1 }, { outcome: 'released' }, { released_at: receipt.changed_at }, { actor: '' }]) {
      await assert.rejects(executeCloudOperation({ origin: 'https://issues.example', operation: acquire, authorize: async () => 'synthetic', fetch: async () => Response.json({ claim_receipt: { ...receipt, ...change } }) }), { code: 'cloud_invalid_response', details: { request_id: acquire.request_id } });
    }
    const shown = await run({ op: 'claim_show', issue_id: created.issue.id }); assert.ok('claim' in shown);
    for (const change of [{ state: 'released' }, { observed_at: -1 }, { lease: { ...shown.claim.lease, issue_id: 'pd-999' } }]) await assert.rejects(executeCloudOperation({ origin: 'https://issues.example', operation: parseOperation({ op: 'claim_show', issue_id: created.issue.id }), authorize: async () => 'synthetic', fetch: async () => Response.json({ claim: { ...shown.claim, ...change } }) }), { code: 'cloud_invalid_response' });
    await assert.rejects(executeCloudOperation({ origin: 'https://issues.example', operation: parseOperation({ op: 'claim_list', limit: 1 }), authorize: async () => 'synthetic', fetch: async () => Response.json({ claims: [shown.claim], next_cursor: 'pd-999' }) }), { code: 'cloud_invalid_response' });
    const claim_proof = { issue_id: receipt.issue_id, incarnation: receipt.incarnation, session_id: receipt.session_id, generation: receipt.generation };
    for (const command of [acquire, parseOperation({ op: 'claim_renew', claim_proof, expected_revision: 1, request_id: crypto.randomUUID() }), parseOperation({ op: 'claim_release', claim_proof, expected_revision: 1, request_id: crypto.randomUUID() })]) {
      if (!('request_id' in command)) throw new Error('Missing request UUID'); let dispatched = 0;
      await assert.rejects(executeCloudOperation({ origin: 'https://issues.example', operation: command, authorize: async () => 'synthetic', fetch: async () => { dispatched++; throw new Error('Response lost'); } }), { code: 'cloud_unavailable', details: { request_id: command.request_id } }); assert.equal(dispatched, 1);
    }
  } finally { sqlite.close(); }
});

test('cloud decoding reads change feed pages and cursor errors and rejects pages that break the cursor', async () => {
  const { sqlite, env } = fixture(); const token = await assertion();
  const worker = (async (_url, options) => handleRequest(new Request('https://issues.example/v1/operations', { ...options, headers: { 'content-type': 'application/json', 'cf-access-jwt-assertion': token } }), env, authenticate)) satisfies typeof fetch;
  const run = (value: unknown, transport: typeof fetch = worker) => executeCloudOperation({ origin: 'https://issues.example', operation: parseOperation(value), authorize: async () => 'synthetic', fetch: transport });
  const reply = (body: unknown, status = 200) => async () => Response.json(body, { status });
  try {
    await run({ op: 'create', prefix: 'pd', request_id: crypto.randomUUID(), tool: 'test', project: 'cloud', body: 'Feed' });
    await run({ op: 'comment', id: 'pd-1', body: 'noted' });
    const page = await run({ op: 'changes', since: 0 }); assert.ok('next_since' in page);
    const { incarnation } = page;
    assert.deepEqual(page.changes.map(({ seq, issue_id, kind, fields, actor }) => ({ seq, issue_id, kind, fields, actor })), [
      { seq: 1, issue_id: 'pd-1', kind: 'created', fields: [], actor: 'access:owner' },
      { seq: 2, issue_id: 'pd-1', kind: 'commented', fields: [], actor: 'access:owner' },
    ]);
    assert.equal(page.next_since, 2);
    const waited = await run({ op: 'wait', since: 0, timeout: 0 });
    assert.ok('changes' in waited);
    assert.deepEqual(waited.changes.map(change => change.seq), [1, 2]);
    const other = 'f'.repeat(32);
    await assert.rejects(run({ op: 'wait', since: 1, incarnation: other, timeout: 0 }), { code: 'incarnation_mismatch', details: { incarnation, next_since: 2 } });
    await assert.rejects(run({ op: 'changes', since: 1, incarnation: other }), { code: 'incarnation_mismatch', details: { incarnation, next_since: 2 } });
    sqlite.exec(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 10000)
      INSERT INTO change_events(issue_id, kind, fields_json, occurred_at, actor) SELECT 'pd-1', 'commented', '[]', unixepoch(), 'retention' FROM n`);
    await assert.rejects(run({ op: 'changes', since: 1, incarnation }), { code: 'cursor_expired', details: { incarnation, next_since: 10002 } });

    const [created, commented] = page.changes; assert.ok(created && commented);
    const later = { ...commented, kind: 'claim_reclaimed', fields: ['reclaimed_at'] };
    assert.deepEqual(await run({ op: 'changes', since: 0, limit: 2 }, reply({ incarnation, changes: [created, later], next_since: 9 })), { incarnation, changes: [created, later], next_since: 9 });
    for (const [operation, body] of [
      [{ op: 'changes', since: 0, limit: 1 }, { ...page }],
      [{ op: 'changes', since: 0 }, { ...page, changes: [commented, created] }],
      [{ op: 'changes', since: 0 }, { ...page, changes: [created, created] }],
      [{ op: 'changes', since: 1, incarnation }, { ...page }],
      [{ op: 'changes', since: 0 }, { ...page, next_since: 1 }],
      [{ op: 'changes', since: 0 }, { ...page, next_since: undefined }],
      [{ op: 'changes', since: 0, incarnation: other }, { ...page }],
      [{ op: 'changes', since: 0 }, { ...page, changes: [{ ...created, incarnation: other }] }],
      [{ op: 'changes', since: 0 }, { ...page, changes: [{ ...created, kind: 'Created' }] }],
      [{ op: 'changes', since: 0 }, { ...page, changes: [{ ...created, fields: ['Body'] }] }],
      [{ op: 'changes', since: 0 }, { ...page, changes: [{ ...created, fields: undefined }] }],
      [{ op: 'changes', since: 0 }, { ...page, changes: [{ ...created, actor: '' }] }],
      [{ op: 'changes', since: 0 }, { ...page, changes: [{ ...created, occurred_at: -1 }] }],
      [{ op: 'changes', since: 0, kinds: ['created'] }, { ...page }],
      [{ op: 'changes', since: 0, issue_ids: ['pd-2'] }, { ...page }],
    ] satisfies [Record<string, unknown>, unknown][]) await assert.rejects(run(operation, reply(body)), { code: 'cloud_invalid_response' }, JSON.stringify({ operation, body }));
    for (const [operation, error] of [
      [{ op: 'changes', since: 0 }, { code: 'incarnation_mismatch', details: { incarnation, next_since: 2 } }],
      [{ op: 'changes', since: 1, incarnation }, { code: 'incarnation_mismatch', details: { incarnation, next_since: 2 } }],
      [{ op: 'changes', since: 1, incarnation }, { code: 'incarnation_mismatch', details: { incarnation: 'bad', next_since: 2 } }],
      [{ op: 'changes', since: 5, incarnation }, { code: 'cursor_expired', details: { incarnation, next_since: 5 } }],
      [{ op: 'changes', since: 1, incarnation }, { code: 'cursor_expired', details: { incarnation: other, next_since: 9 } }],
      [{ op: 'changes', since: 1, incarnation }, { code: 'cursor_expired', details: { incarnation } }],
      [{ op: 'show', id: 'pd-1' }, { code: 'cursor_expired', details: { incarnation, next_since: 9 } }],
    ] satisfies [Record<string, unknown>, Record<string, unknown>][]) await assert.rejects(run(operation, reply({ error: { message: 'x', ...error } }, 409)), { code: 'cloud_invalid_response' }, JSON.stringify({ operation, error }));
  } finally { sqlite.close(); }
});

test('response boundary rejects HTML, redirects, missing fields, oversized bodies and unsafe error details', async () => {
  const replies = [new Response('<html>secret</html>'), new Response('', { status: 302, headers: { location: 'https://other.example' } }),
    Response.json({}), Response.json({ actor: 'x' }, { headers: { 'content-length': String(8 * 1024 * 1024 + 1) } }),
    Response.json({ error: { code: 'invalid_input', message: 'secret', details: { token: 'secret' } } }, { status: 400 }),
    new Response('x'.repeat(8 * 1024 * 1024 + 1), { headers: { 'content-type': 'application/json' } })];
  for (const response of replies) await assert.rejects(executeCloudOperation({ origin: 'https://issues.example', operation: { op: 'actor' },
    authorize: async () => 'secret', fetch: async () => response }), { code: 'cloud_invalid_response' });
  for (const [status, code] of [[401, 'auth_required'], [403, 'denied']] satisfies [number, string][]) {
    await assert.rejects(executeCloudOperation({ origin: 'https://issues.example', operation: { op: 'actor' }, authorize: async () => 'secret',
      fetch: async () => new Response('<html>secret</html>', { status }) }), { code });
  }
  await assert.rejects(executeCloudOperation({ origin: 'http://127.0.0.1', operation: { op: 'actor' }, authorize: async () => 'secret' }), { code: 'invalid_configuration' });
});

test('transport reports unavailable signing keys with fixed guidance and retains the create request ID', async () => {
  const requestId = crypto.randomUUID();
  const operation = parseOperation({ op: 'create', prefix: 'pd', request_id: requestId, tool: 'test', project: 'cloud', body: 'sample' });
  let requests = 0;
  let sentOperation: unknown;
  await assert.rejects(executeCloudOperation({ origin: 'https://issues.example', operation, authorize: async () => 'synthetic-secret',
    fetch: async (_url, init) => {
      requests += 1;
      sentOperation = JSON.parse(String(init?.body));
      return Response.json({ error: { code: 'jwks_unavailable', message: 'Authentication unavailable' } }, { status: 503 });
    } }), error => {
      assert.ok(error instanceof PolylinedbError);
      assert.equal(error.code, 'jwks_unavailable');
      assert.equal(error.message, 'Cloud signing keys are temporarily unavailable. Retry later with the same request ID when one was returned.');
      assert.equal(error.status, 503);
      assert.deepEqual(error.details, { request_id: requestId });
      return true;
    });
  assert.equal(requests, 1);
  assert.deepEqual(sentOperation, operation);
});

test('transport reports the daily storage limit with fixed guidance and retains the create request ID', async () => {
  const requestId = crypto.randomUUID();
  const operation = parseOperation({ op: 'create', prefix: 'pd', request_id: requestId, tool: 'test', project: 'cloud', body: 'sample' });
  await assert.rejects(executeCloudOperation({ origin: 'https://issues.example', operation, authorize: async () => 'synthetic-secret',
    fetch: async () => Response.json({ error: { code: 'storage_limit_reached', message: 'server text' } }, { status: 503 }) }), error => {
      assert.ok(error instanceof PolylinedbError);
      assert.equal(error.code, 'storage_limit_reached');
      assert.equal(error.message, 'The cloud database reached its daily Cloudflare limit. Retry after 00:00 UTC with the same request ID when one was returned.');
      assert.equal(error.status, 503);
      assert.deepEqual(error.details, { request_id: requestId });
      return true;
    });
});

test('transport rejects malformed JWKS errors and JWKS codes under other statuses', async () => {
  const exact = { error: { code: 'jwks_unavailable', message: 'Authentication unavailable' } };
  const invalidResponses = [
    { status: 503, body: { error: { ...exact.error, message: 'x'.repeat(4097) } } },
    { status: 503, body: { error: { ...exact.error, message: 42 } } },
    { status: 502, body: exact },
    ...[400, 404, 409].map(status => ({ status, body: exact })),
  ];
  for (const { status, body } of invalidResponses) {
    await assert.rejects(executeCloudOperation({ origin: 'https://issues.example', operation: { op: 'actor' }, authorize: async () => 'secret',
      fetch: async () => Response.json(body, { status }) }), error => {
      assert.ok(error instanceof PolylinedbError);
      assert.equal(error.code, 'cloud_invalid_response', `${status} ${JSON.stringify(body)}`);
      assert.equal(error.status, 502);
      return true;
    });
  }
  for (const [status, code] of [[401, 'auth_required'], [403, 'denied']] satisfies [number, string][]) {
    await assert.rejects(executeCloudOperation({ origin: 'https://issues.example', operation: { op: 'actor' }, authorize: async () => 'secret',
      fetch: async () => Response.json(exact, { status }) }), { code, status });
  }
});

test('transport keeps the read-only and agent gate rejections of the Worker', async () => {
  const send = (operation: Parameters<typeof executeCloudOperation>[0]['operation'], status: number, body: unknown) => executeCloudOperation({
    origin: 'https://issues.example', operation, authorize: async () => 'secret', fetch: async () => Response.json(body, { status }) });
  const comment = parseOperation({ op: 'comment', id: 'pd-1', body: 'note' });
  await assert.rejects(send(comment, 403, { error: { code: 'read_only_actor', message: 'This actor can only read', details: { op: 'comment' } } }),
    { code: 'read_only_actor', status: 403, details: { op: 'comment' } });
  for (const body of [
    { error: { code: 'read_only_actor', message: 'This actor can only read', details: { op: 'update' } } },
    { error: { code: 'read_only_actor', message: 'This actor can only read' } },
    { error: { code: 'actor_not_allowed', message: 'Access denied' } },
  ]) await assert.rejects(send(comment, 403, body), { code: 'denied', status: 403 });
  await assert.rejects(send(comment, 409, { error: { code: 'claim_required', message: 'claim', details: { id: 'pd-1' } } }),
    { code: 'claim_required', status: 409, details: { id: 'pd-1' } });
  await assert.rejects(send(comment, 409, { error: { code: 'claim_required', message: 'expired', details: { id: 'pd-1', claim: { state: 'expired', generation: 1, expires_at: 1000 } } } }),
    { code: 'claim_required', status: 409, details: { id: 'pd-1' } });
  const issue = { id: 'pd-1', tool: 'pd', project: 'test', body: 'Issue', status: 'open', type: 'task', priority: 2, labels: [] as string[],
    versions: { tool: 1, project: 1, body: 1, status: 1, type: 1, priority: 1, labels: 1 },
    created_at: '2020-01-01T00:00:00.000Z', created_by: 'test', updated_at: '2020-01-01T00:00:00.000Z', updated_by: 'test' };
  const update = parseOperation({ op: 'update', id: 'pd-1', changes: [{ field: 'labels', value: ['ready'], expected: 1 }] });
  await assert.rejects(send(update, 409, { error: { code: 'claim_required', message: 'claim', details: { issue, claim: { state: 'expired', generation: 1, expires_at: 1000, note: 'ignored' } } } }),
    { code: 'claim_required', status: 409, details: { issue } });
  await assert.rejects(send(comment, 409, { error: { code: 'claim_required', message: 'claim', details: { id: 'pd-2' } } }), { code: 'cloud_invalid_response' });
  const dependency = parseOperation({ op: 'dependency_add', dependent_id: 'pd-1', blocker_id: 'pd-2', expected_revision: 1, request_id: crypto.randomUUID() });
  await assert.rejects(send(dependency, 409, { error: { code: 'claim_required', message: 'claim', details: { id: 'pd-1' } } }),
    { code: 'claim_required', details: { id: 'pd-1' } });
  const acquire = parseOperation({ op: 'claim_acquire', issue_id: 'pd-3', incarnation: 'a'.repeat(32), session_id: crypto.randomUUID(), request_id: crypto.randomUUID() });
  await assert.rejects(send(acquire, 409, { error: { code: 'not_ready', message: 'ready', details: { id: 'pd-3' } } }),
    { code: 'not_ready', status: 409, details: { id: 'pd-3' } });
  await assert.rejects(send(comment, 409, { error: { code: 'not_ready', message: 'ready', details: { id: 'pd-1' } } }), { code: 'cloud_invalid_response' });
});

test('cloud client decodes a requested no-op release of an expired own lease and rejects a lease the proof does not name', async () => {
  const { sqlite, env } = fixture();
  const token = await assertion();
  const worker = (async (_url, options) => handleRequest(new Request('https://issues.example/v1/operations', { ...options, headers: { 'content-type': 'application/json', 'cf-access-jwt-assertion': token } }), env, authenticate)) satisfies typeof fetch;
  const run = (value: unknown, transport: typeof fetch = worker) => executeCloudOperation({ origin: 'https://issues.example', operation: parseOperation(value), authorize: async () => 'synthetic', fetch: transport });
  const reply = (body: unknown, status = 200) => async () => Response.json(body, { status });
  try {
    const created = await run({ op: 'create', prefix: 'pd', request_id: crypto.randomUUID(), tool: 'test', project: 'cloud', body: 'Claim' });
    assert.ok('issue' in created);
    const inspection = await run({ op: 'claim_show', issue_id: created.issue.id });
    assert.ok('claim' in inspection);
    const session_id = crypto.randomUUID();
    const acquired = await run({ op: 'claim_acquire', issue_id: created.issue.id, incarnation: inspection.claim.store_incarnation, session_id, request_id: crypto.randomUUID() });
    assert.ok('claim_receipt' in acquired);
    const claim_proof = { issue_id: created.issue.id, incarnation: acquired.claim_receipt.incarnation, session_id, generation: acquired.claim_receipt.generation };
    sqlite.prepare('UPDATE issue_claims SET acquired_at = 100, changed_at = 100, expires_at = 1000 WHERE issue_id = ?').run(created.issue.id);
    await assert.rejects(run({ op: 'claim_release', claim_proof, expected_revision: 1, request_id: crypto.randomUUID() }), { code: 'claim_conflict', status: 409 });
    const released = JSON.parse(JSON.stringify(await run({ op: 'claim_release', claim_proof, expected_revision: 1, request_id: crypto.randomUUID(), expired_noop: true })));
    assert.equal(released.released, false);
    assert.equal(released.current.state, 'expired');
    assert.equal(released.current.lease.revision, 1);
    assert.equal(released.current.lease.released_at, null);
    const current = released.current;
    const operation = parseOperation({ op: 'claim_release', claim_proof, expected_revision: 99, request_id: crypto.randomUUID(), expired_noop: true });
    const decoded = JSON.parse(JSON.stringify(await executeCloudOperation({ origin: 'https://issues.example', operation, authorize: async () => 'synthetic', fetch: reply({ released: false, current, extra: true }) })));
    assert.equal(decoded.released, false);
    assert.equal(decoded.current.state, 'expired');
    assert.equal(decoded.current.lease.session_id, session_id);
    for (const body of [
      { released: true, current },
      { released: false, current: { ...current, state: 'active' } },
      { released: false, current: { ...current, issue_id: 'pd-999' } },
      { released: false, current: { ...current, lease: { ...current.lease, session_id: crypto.randomUUID() } } },
      { released: false, current, claim_receipt: acquired.claim_receipt },
    ]) {
      await assert.rejects(executeCloudOperation({ origin: 'https://issues.example', operation, authorize: async () => 'synthetic', fetch: reply(body) }), { code: 'cloud_invalid_response' });
    }
  } finally { sqlite.close(); }
});
