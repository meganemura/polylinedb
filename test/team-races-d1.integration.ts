// Runs the team race, replay, close, and paging cases on local workerd D1; test/team-races.test.ts runs them on local SQLite.
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { d1Executor } from '../src/service/d1.ts';
import { SCHEMA_STATEMENTS, schemaUpgradeStatements } from '../src/records/persistence/persistence.ts';
import { SCHEMA_V16_STATEMENTS } from '../src/records/persistence/schema-v16.ts';
import { executeOperation, parseOperation } from '../src/records/index.ts';
import { runTeamRaces } from './fixtures/team-races.ts';

const modulePath = process.argv[2];
const { Miniflare } = await import(modulePath ? pathToFileURL(modulePath).href : 'miniflare');
const binding = (name: string) => ({ type: 'd1', name });
const runtime = new Miniflare({ workers: [{ config: { name: 'team-races-test', compatibilityDate: '2026-09-25',
  manifest: { mainModule: 'index.js', modules: { 'index.js': { type: 'esm', contents: 'export default { fetch() { return new Response(null); } }' } } },
  env: { DB: binding('team'), POPULATED: binding('team-v16-populated') } } }] });
try {
  const schema = "SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' ORDER BY name";
  const database = await runtime.getD1Database('DB'); await database.batch(SCHEMA_STATEMENTS.map(sql => database.prepare(sql)));
  assert.ok((await runTeamRaces(d1Executor(database), 'pd')).length >= 20);

  // A store written before team coordination upgrades to the canonical DDL, keeps its issue, and that issue can then be started.
  const populated = await runtime.getD1Database('POPULATED'); await populated.batch(SCHEMA_V16_STATEMENTS.map(sql => populated.prepare(sql)));
  const db = d1Executor(populated);
  const run = async (value: Record<string, unknown>): Promise<any> => executeOperation(db, parseOperation({ request_id: crypto.randomUUID(), ...value }), 'access:owner');
  const { issue } = await run({ op: 'create', prefix: 'pd', tool: 'test', project: 'team', body: 'Before teams', labels: ['ready'] });
  await populated.batch(schemaUpgradeStatements(16).map(sql => populated.prepare(sql)));
  assert.deepEqual((await populated.prepare(schema).all()).results, (await database.prepare(schema).all()).results);
  const shown: any = await executeOperation(db, parseOperation({ op: 'show', id: issue.id }), 'access:owner');
  assert.deepEqual(shown.issue, issue, 'the upgrade changes no issue');
  await run({ op: 'team_start', project: 'team', target: issue.id, session_id: crypto.randomUUID() });
  process.stdout.write('PASS: workerd D1 refuses team writes that lose a race without a trace, replays each write once after a lost response, applies the rules of close, pages every open issue inside the byte limit, and upgrades a schema 16 store to the canonical schema 17 DDL\n');
} finally { await runtime.dispose(); }
