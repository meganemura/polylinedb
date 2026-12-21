// Plays one team's day with two clients that share nothing but the store: the pd command, as real processes, and an MCP client.
// Each agent acts only on what its own answers show, so an ID that a replacement would need from an old conversation fails the run.
// It measures what the coordination costs; it does not show how well a model follows the answers.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { childStarted, runChild } from './child-run.ts';

type Json = Record<string, any>;
export type TrialStore = {
  /** Sends one signed-in request to the Worker, as the access proxy in front of it does. */
  forward: (path: string, body: string) => Promise<{ status: number; text: string }>;
  query: (sql: string, ...params: (string | number)[]) => Promise<Json[]>;
};
export type TrialCost = { calls: number; bytes: number; joins: number; patrols: number };

const origin = 'https://issues.example.invalid';
const token = 'synthetic-access-token';

/** The stand-in for the access proxy: the command's saved token gets in, and nothing else does. */
async function proxy(store: TrialStore) {
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      if (request.headers.authorization !== `Bearer ${token}`) { response.writeHead(401).end(); return; }
      store.forward(request.url ?? '/', Buffer.concat(chunks).toString('utf8')).then(
        ({ status, text }) => response.writeHead(status, { 'content-type': 'application/json' }).end(text),
        () => response.writeHead(500).end(),
      );
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => { server.closeAllConnections(); server.close(); } };
}

export async function runTeamTrial(store: TrialStore): Promise<TrialCost> {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'pd-team-trial-')));
  const gate = await proxy(store);
  const cost: TrialCost = { calls: 0, bytes: 0, joins: 0, patrols: 0 };
  const joined = new Set<string>();
  // The first context of a session is its join. Any later one is a patrol: the agent looked although nothing told it to.
  const count = (session: string, reads: boolean, text: string) => {
    cost.calls += 1;
    cost.bytes += Buffer.byteLength(text);
    if (reads) { if (joined.has(session)) cost.patrols += 1; else { joined.add(session); cost.joins += 1; } }
  };
  const project = 'synthetic/trial';

  const cli = async (checkout: string) => {
    const cwd = join(root, checkout);
    mkdirSync(cwd);
    const credential = join(root, `${checkout}-credential`);
    writeFileSync(credential, 'pd-oauth-v1:' + Buffer.from(JSON.stringify({ version: 1, resource: origin,
      metadata: { issuer: 'https://auth.example.invalid', authorization: 'https://auth.example.invalid/authorize',
        token: 'https://auth.example.invalid/token', registration: 'https://auth.example.invalid/register', revocation: null },
      registration: { clientId: 'synthetic-public-client', redirectUri: 'http://127.0.0.1:12345/callback/0123456789abcdef0123456789abcdef' },
      grant: { accessToken: token, refreshToken: 'synthetic-refresh-token', expiresAt: Date.now() + 3_600_000, scope: '' } })).toString('base64'), { mode: 0o600 });
    const env: NodeJS.ProcessEnv = { ...process.env, XDG_CONFIG_HOME: join(root, `${checkout}-config`), XDG_DATA_HOME: join(root, `${checkout}-data`),
      POLYLINEDB_CONNECTION: undefined, POLYLINEDB_DATA_DIR: undefined, POLYLINEDB_ACTOR: undefined, POLYLINEDB_SESSION_ID: undefined,
      PD_AUTH_FIXTURE_STATE: credential, PD_AUTH_FIXTURE_MODE: 'normal', PD_AUTH_FIXTURE_TRACE: join(root, 'credential-outcomes.jsonl'),
      PD_CLOUD_FIXTURE_FORWARD: gate.url };
    const command = async (args: string[]): Promise<string> => {
      const result = await runChild(`pd ${args.join(' ')}`, process.execPath,
        ['--import', childStarted, '--import', new URL('./cli-auth-preload.ts', import.meta.url).pathname, new URL('../../src/cli.ts', import.meta.url).pathname, ...args], { cwd, env });
      assert.equal(result.status, 0, `pd ${args.join(' ')}: ${result.stderr}`);
      return result.stdout;
    };
    execFileSync('git', ['init', '--quiet', cwd]);
    await command(['connection', 'add', 'cloud', '--url', origin]);
    await command(['init', '--connection', 'cloud', '--tool', 'demo', '--project', project, '--prefix', 'tt']);
    return async (...args: string[]): Promise<Json> => {
      const text = await command(args);
      count(checkout, args[0] === 'context', text);
      return JSON.parse(text);
    };
  };

  const mcp = () => {
    const session_id = crypto.randomUUID();
    return async (name: string, input: Json): Promise<Json> => {
      const writes = name !== 'team_context';
      const { status, text } = await store.forward('/mcp', JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name,
        arguments: { project, ...input, ...(writes ? { session_id, request_id: crypto.randomUUID() } : {}) } } }));
      assert.equal(status, 200, text);
      const result = JSON.parse(text).result as Json;
      assert.equal(result.isError, false, text);
      count(session_id, !writes, text);
      return result.structuredContent;
    };
  };

  const setup = async (operation: Json): Promise<Json> => {
    const { status, text } = await store.forward('/v1/operations', JSON.stringify({ project, request_id: crypto.randomUUID(), ...operation }));
    assert.equal(status, 200, text);
    return JSON.parse(text);
  };
  const work = async (body: string, extra: Json = {}): Promise<string> => (await setup({ op: 'create', prefix: 'tt', tool: 'demo', body, ...extra })).issue.id;
  const told = (answer: Json, kind: string): Json => {
    const found = answer.notifications.items.filter((item: Json) => item.kind === kind);
    assert.equal(found.length, 1, `one ${kind} notice, got ${JSON.stringify(answer.notifications.items)}`);
    return found[0];
  };
  /** A session that ends without a word leaves its lease until the deadline, so the trial moves the deadline instead of waiting. */
  const stopped = (id: string) => store.query('UPDATE issue_claims SET acquired_at = acquired_at - 7200, changed_at = changed_at - 7200, expires_at = unixepoch() - 1 WHERE issue_id = ? RETURNING issue_id', id);

  try {
    const goal = await work('Goal: ship the widget parser', { type: 'epic' });
    const mine = { parent: goal, labels: ['ready', 'role:builder'] };
    const tokenizer = await work('Write the tokenizer', mine);
    const benchmark = await work('Add benchmarks', mine);
    for (const [slug, title] of [['builder', 'Builder'], ['reviewer', 'Reviewer']]) await setup({ op: 'role_put', slug, title, charter: `${title} of the parser` });

    // The builder asks a question and goes on with other work.
    const builder = await cli('builder');
    const join1 = (await builder('context', '--role', 'builder')).team_context;
    assert.deepEqual(join1.next.map((row: Json) => row.id).sort(), [tokenizer, benchmark].sort());
    await builder('start', tokenizer, '--role', 'builder');
    await builder('ask', 'reviewer', '--role', 'builder', '--work', tokenizer, '--body', 'Does empty input give [] or an error?', '--expires-in', '86400');
    await builder('start', benchmark, '--role', 'builder');

    // The reviewer, on MCP, finds the question by joining, and answers it.
    const reviewer = mcp();
    const join2 = (await reviewer('team_context', { role: 'reviewer' })).team_context;
    assert.equal(join2.next[0].kind, 'request');
    await reviewer('team_start', { target: join2.next[0].id, role: 'reviewer' });
    await reviewer('team_done', { target: join2.next[0].id, role: 'reviewer', result: 'It gives [].' });

    // The answer arrives with the builder's next ordinary write.
    const progress = await builder('update', benchmark, '--role', 'builder', '--note', 'Three inputs measured', '--next', 'Measure 1 MB input');
    assert.match(told(progress, 'request_answered').summary, /gives \[\]/);
    const offer1 = await builder('handoff', tokenizer, '--role', 'builder', '--to', 'reviewer', '--next', 'Check the edge cases', '--evidence', 'https://ci.example/1');

    // The reviewer accepts, finds a gap, and gives the work back. The builder hears of it, closes the gap, and offers it again.
    await reviewer('team_start', { target: offer1.request.id, role: 'reviewer' });
    await reviewer('team_done', { target: offer1.request.id, role: 'reviewer', outcome: 'return', reason: 'A lone quote is not covered' });
    const heard = await builder('update', benchmark, '--role', 'builder', '--note', '1 MB input measured', '--next', 'Write the table');
    const returned = told(heard, 'request_returned');
    await builder('start', returned.work_id, '--role', 'builder');
    await builder('update', returned.work_id, '--role', 'builder', '--note', 'Lone quote covered', '--decision', 'A lone quote is an error', '--reason', 'The grammar has no open string');
    await builder('handoff', returned.work_id, '--role', 'builder', '--to', 'reviewer', '--next', 'Check the lone quote and close', '--evidence', 'https://ci.example/2');

    // This reviewer stops. A new one, on the command line, has only its role name.
    const reviewer2 = await cli('reviewer');
    const join3 = (await reviewer2('context', '--role', 'reviewer')).team_context;
    assert.equal(join3.next[0].kind, 'request');
    assert.ok(join3.knowledge.some((row: Json) => row.summary === 'A lone quote is an error'));
    const accepted = await reviewer2('start', join3.next[0].id, '--role', 'reviewer');
    assert.equal(accepted.work.id, tokenizer);
    await reviewer2('done', accepted.work.id, '--role', 'reviewer', '--result', 'Edge cases hold', '--evidence', 'https://ci.example/3');

    // The builder stops in the middle of the benchmarks. A new one, on MCP, goes on from the recorded next step.
    assert.equal((await stopped(benchmark)).length, 1);
    const builder2 = mcp();
    const join4 = (await builder2('team_context', { role: 'builder' })).team_context;
    const left = join4.work.find((row: Json) => row.id === join4.next[0].id);
    assert.deepEqual([left.id, left.claim_state, left.next_step], [benchmark, 'expired', 'Write the table']);
    await builder2('team_start', { target: left.id, role: 'builder' });
    await builder2('team_done', { target: left.id, role: 'builder', result: 'Table written', evidence: 'https://ci.example/4' });

    const issues = await store.query('SELECT id, status FROM issues WHERE project = ? ORDER BY id', project);
    assert.deepEqual(issues, [goal, tokenizer, benchmark].sort().map(id => ({ id, status: id === goal ? 'open' : 'closed' })));
    // Nobody wrote anything twice, and nobody needed a label of their own.
    const bodies = await store.query('SELECT c.body FROM comments AS c JOIN issues AS i ON i.id = c.issue_id WHERE i.project = ?', project);
    assert.equal(new Set(bodies.map(row => row.body)).size, bodies.length);
    const requests = await store.query('SELECT kind, state FROM team_requests WHERE project = ? ORDER BY id', project);
    assert.deepEqual(requests, [{ kind: 'ask', state: 'answered' }, { kind: 'handoff', state: 'returned' }, { kind: 'handoff', state: 'completed' }]);
    const labels = await store.query("SELECT DISTINCT j.value AS label FROM issues, json_each(labels_json) AS j WHERE project = ? AND j.value <> 'ready' AND j.value NOT LIKE 'role:%'", project);
    assert.deepEqual(labels, []);
    assert.deepEqual([cost.joins, cost.patrols], [4, 0]);
    return cost;
  } finally {
    gate.close();
    rmSync(root, { recursive: true, force: true });
  }
}
