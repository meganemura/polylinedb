/** Verifies the 6 daily team coordination operations across Cloud HTTP (/v1/operations) and Remote MCP (/mcp), including mixed HTTP/MCP collaboration and handover. */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { storageOf } from 'solarsql/node';
import { createAccessVerifier } from '../src/service/access.ts';
import { handleRequest } from '../src/service/index.ts';
import { SCHEMA_SQL } from '../src/records/persistence/schema.ts';

const pair = await crypto.subtle.generateKey(
  { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
  true,
  ['sign', 'verify'],
);
const publicKey = await crypto.subtle.exportKey('jwk', pair.publicKey);
const issuer = 'https://polylinedb-test.cloudflareaccess.com';
const authenticate = createAccessVerifier(async () =>
  Response.json({ keys: [{ ...publicKey, kid: 'test', alg: 'RS256', use: 'sig' }] }),
);

async function makeJwt(sub: string): Promise<string> {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const encoded = `${encode({ alg: 'RS256', kid: 'test' })}.${encode({
    iss: issuer,
    aud: ['polylinedb-test'],
    sub,
    exp: Math.floor(Date.now() / 1000) + 300,
  })}`;
  const signature = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', pair.privateKey, new TextEncoder().encode(encoded));
  return `${encoded}.${Buffer.from(signature).toString('base64url')}`;
}

function makeWorkerEnv(actors = '["access:alice","access:bob"]') {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(SCHEMA_SQL);
  const storage = storageOf(sqlite);
  const prepare = (sql: string) => {
    const make = (params: (string | number | null)[]) => ({
      sql,
      params,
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
      } catch (error) {
        sqlite.exec('ROLLBACK');
        throw error;
      }
    },
  };
  const env = {
    DB,
    ACCESS_TEAM_DOMAIN: 'polylinedb-test.cloudflareaccess.com',
    ACCESS_AUD: 'polylinedb-test',
    ACCESS_ACTORS: actors,
    ALLOWED_ORIGINS: '["https://client.example"]',
  };
  return { sqlite, env };
}

async function callHttp(env: ReturnType<typeof makeWorkerEnv>['env'], jwt: string, body: Record<string, unknown>) {
  const res = await handleRequest(
    new Request('https://pd.example/v1/operations', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'cf-access-jwt-assertion': jwt,
      },
      body: JSON.stringify(body),
    }),
    env,
    authenticate,
  );
  return { status: res.status, json: await res.json() as any };
}

async function callMcp(env: ReturnType<typeof makeWorkerEnv>['env'], jwt: string, method: string, params: Record<string, unknown> = {}) {
  const res = await handleRequest(
    new Request('https://pd.example/mcp', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        'mcp-protocol-version': '2025-11-25',
        'cf-access-jwt-assertion': jwt,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    }),
    env,
    authenticate,
  );
  return { status: res.status, json: await res.json() as any };
}

describe('team coordination over Cloud HTTP and Remote MCP', () => {
  it('exposes all 6 team tools in MCP tools/list with correct readOnly annotations', async () => {
    const { sqlite, env } = makeWorkerEnv();
    try {
      const jwt = await makeJwt('alice');
      const listed = await callMcp(env, jwt, 'tools/list');
      assert.equal(listed.status, 200);
      const tools = listed.json.result.tools as { name: string; annotations: { readOnlyHint: boolean } }[];
      const names = new Set(tools.map((t) => t.name));
      for (const expected of ['team_context', 'team_start', 'team_update', 'team_ask', 'team_handoff', 'team_done']) {
        assert.ok(names.has(expected), `MCP tools/list must advertise ${expected}`);
      }
      const ctxTool = tools.find((t) => t.name === 'team_context');
      assert.equal(ctxTool?.annotations.readOnlyHint, true);
      const startTool = tools.find((t) => t.name === 'team_start');
      assert.equal(startTool?.annotations.readOnlyHint, false);
    } finally {
      sqlite.close();
    }
  });

  it('runs mixed HTTP (client A) and MCP (client B) collaboration on shared cloud store with identical semantics and isolation', async () => {
    const { sqlite, env } = makeWorkerEnv();
    try {
      const jwtAlice = await makeJwt('alice');
      const jwtBob = await makeJwt('bob');
      const project = 'cloud/team-demo';
      const sessAlice = randomUUID();
      const sessBob = randomUUID();

      // Setup via HTTP
      const created = await callHttp(env, jwtAlice, {
        op: 'create', prefix: 'pd', tool: 'demo', project, body: 'Cloud feature task', labels: ['ready'], request_id: randomUUID(),
      });
      assert.equal(created.status, 200);
      const workId = created.json.issue.id;
      await callHttp(env, jwtAlice, { op: 'role_put', project, slug: 'builder', title: 'Builder', charter: 'Build', request_id: randomUUID() });
      await callHttp(env, jwtAlice, { op: 'role_put', project, slug: 'reviewer', title: 'Reviewer', charter: 'Review', request_id: randomUUID() });

      // Alice (HTTP) starts work, updates, and hands off to reviewer
      const started = await callHttp(env, jwtAlice, {
        op: 'team_start', project, target: workId, role: 'builder', session_id: sessAlice, request_id: randomUUID(),
      });
      assert.equal(started.status, 200);
      assert.equal(started.json.work.status, 'in_progress');

      // Competing Bob (MCP) trying to start same work gets claim_conflict
      const conflict = await callMcp(env, jwtBob, 'tools/call', {
        name: 'team_start',
        arguments: { project, target: workId, role: 'reviewer', session_id: sessBob, request_id: randomUUID() },
      });
      assert.equal(conflict.json.result.isError, true);
      const conflictErr = JSON.parse(conflict.json.result.content[0].text);
      assert.equal(conflictErr.error.code, 'claim_conflict');

      // Alice hands off via HTTP
      const handoff = await callHttp(env, jwtAlice, {
        op: 'team_handoff', project, work_id: workId, to_role: 'reviewer', from_role: 'builder',
        next_step: 'Verify in cloud', evidence: 'checks green', session_id: sessAlice, request_id: randomUUID(),
      });
      assert.equal(handoff.status, 200);
      const reqId = handoff.json.request.id;

      // Bob reads context via MCP -> sees incoming handoff and unread notification in ONE call
      const bobCtx = await callMcp(env, jwtBob, 'tools/call', {
        name: 'team_context',
        arguments: { project, role: 'reviewer' },
      });
      assert.equal(bobCtx.json.result.isError, false);
      const ctxPayload = JSON.parse(bobCtx.json.result.content[0].text);
      assert.equal(ctxPayload.team_context.requests.incoming[0].id, reqId);
      assert.equal(ctxPayload.team_context.notifications.unread_count, 1);

      // Bob accepts handoff and completes work via MCP
      const accepted = await callMcp(env, jwtBob, 'tools/call', {
        name: 'team_start',
        arguments: { project, target: reqId, role: 'reviewer', session_id: sessBob, request_id: randomUUID() },
      });
      assert.equal(accepted.json.result.isError, false);
      const done = await callMcp(env, jwtBob, 'tools/call', {
        name: 'team_done',
        arguments: { project, target: workId, role: 'reviewer', session_id: sessBob, result: 'Verified in cloud', request_id: randomUUID() },
      });
      assert.equal(done.json.result.isError, false);
      const donePayload = JSON.parse(done.json.result.content[0].text);
      assert.equal(donePayload.work.status, 'closed');

      // Alice sees completion notification on HTTP context call
      const aliceCtx = await callHttp(env, jwtAlice, { op: 'team_context', project, role: 'builder' });
      assert.ok(aliceCtx.json.team_context.notifications.items.some((n: any) => n.kind === 'work_done' && n.work_id === workId));

      // Unauthorized caller is rejected by Access
      const jwtMallory = await makeJwt('mallory');
      const unauth = await callHttp(env, jwtMallory, { op: 'team_context', project });
      assert.equal(unauth.status, 403);
    } finally {
      sqlite.close();
    }
  });
});
