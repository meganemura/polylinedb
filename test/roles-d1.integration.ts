// Runs the role flows on local workerd D1; test/roles.test.ts runs them on local SQLite.
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { d1Executor } from '../src/service/d1.ts';
import { SCHEMA_STATEMENTS, schemaUpgradeStatements } from '../src/records/persistence/persistence.ts';
import { SCHEMA_V15_STATEMENTS } from '../src/records/persistence/schema-v15.ts';
import { executeOperation, parseOperation } from '../src/records/index.ts';
import { runRolesFlow } from './fixtures/roles-flow.ts';

const modulePath = process.argv[2];
const { Miniflare } = await import(modulePath ? pathToFileURL(modulePath).href : 'miniflare');
const binding = (name: string) => ({ type: 'd1', name });
const runtime = new Miniflare({ workers: [{ config: { name: 'roles-test', compatibilityDate: '2026-09-25',
  manifest: { mainModule: 'index.js', modules: { 'index.js': { type: 'esm', contents: 'export default { fetch() { return new Response(null); } }' } } },
  env: { DB: binding('roles'), POPULATED: binding('roles-v15-populated') } } }] });
try {
  const schema = "SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' ORDER BY name";
  const database = await runtime.getD1Database('DB'); await database.batch(SCHEMA_STATEMENTS.map(sql => database.prepare(sql)));
  await runRolesFlow(d1Executor(database));

  // A store written before roles upgrades to the canonical DDL, holds no role, and then takes one.
  const populated = await runtime.getD1Database('POPULATED'); await populated.batch(SCHEMA_V15_STATEMENTS.map(sql => populated.prepare(sql)));
  const before = d1Executor(populated);
  await executeOperation(before, parseOperation({ op: 'create', prefix: 'ro', request_id: crypto.randomUUID(), tool: 'test', project: 'roles', body: 'Before roles' }), 'access:owner');
  await populated.batch(schemaUpgradeStatements(15).map(sql => populated.prepare(sql)));
  assert.deepEqual((await populated.prepare(schema).all()).results, (await database.prepare(schema).all()).results);
  const empty = await executeOperation(before, parseOperation({ op: 'role_list', project: 'roles' }), 'access:owner');
  assert.ok('team' in empty && empty.team.roles.length === 0, 'the upgrade adds no role');
  await executeOperation(before, parseOperation({ op: 'role_put', project: 'roles', slug: 'lead', title: 'Lead', charter: 'Keeps the plan', request_id: crypto.randomUUID() }), 'access:owner');
  const after = await executeOperation(before, parseOperation({ op: 'role_list', project: 'roles' }), 'access:owner');
  assert.ok('team' in after);
  assert.deepEqual(after.team.roles.map(row => [row.slug, row.state]), [['lead', 'unheld']]);
  process.stdout.write('PASS: workerd D1 creates roles under a version check, opens one hold per role at a time, replaces a holder with a reason, keeps every turn as holder history, replays each call, derives the board state worst first, moves every role and hold with a project rename, and upgrades a schema 15 store to the canonical schema 16 DDL with no role\n');
} finally { await runtime.dispose(); }
