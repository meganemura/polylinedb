// Runs the moved names flow on local workerd D1; test/moved-names.test.ts runs it on local SQLite.
import { pathToFileURL } from 'node:url';
import { d1Executor } from '../src/service/d1.ts';
import { SCHEMA_STATEMENTS } from '../src/records/persistence/persistence.ts';
import { runMovedNamesFlow } from './fixtures/moved-names-flow.ts';

const modulePath = process.argv[2];
const { Miniflare } = await import(modulePath ? pathToFileURL(modulePath).href : 'miniflare');
const runtime = new Miniflare({ workers: [{ config: { name: 'moved-names-test', compatibilityDate: '2026-09-25',
  manifest: { mainModule: 'index.js', modules: { 'index.js': { type: 'esm', contents: 'export default { fetch() { return new Response(null); } }' } } },
  env: { DB: { type: 'd1', name: 'moved' } } } }] });
try {
  const database = await runtime.getD1Database('DB'); await database.batch(SCHEMA_STATEMENTS.map(sql => database.prepare(sql)));
  await runMovedNamesFlow(d1Executor(database));
  process.stdout.write('PASS: workerd D1 leaves a renamed project as a link, gives moved issues new keys, and every old name and key leads to the current one\n');
} finally { await runtime.dispose(); }
