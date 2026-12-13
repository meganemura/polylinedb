// Runs the project listing and rename flow on local workerd D1; test/projects.test.ts runs it on local SQLite.
import { pathToFileURL } from 'node:url';
import { d1Executor } from '../src/service/d1.ts';
import { SCHEMA_STATEMENTS } from '../src/records/persistence/persistence.ts';
import { runProjectsFlow } from './fixtures/projects-flow.ts';

const modulePath = process.argv[2];
const { Miniflare } = await import(modulePath ? pathToFileURL(modulePath).href : 'miniflare');
const runtime = new Miniflare({ workers: [{ config: { name: 'projects-test', compatibilityDate: '2026-09-25',
  manifest: { mainModule: 'index.js', modules: { 'index.js': { type: 'esm', contents: 'export default { fetch() { return new Response(null); } }' } } },
  env: { DB: { type: 'd1', name: 'projects' } } } }] });
try {
  const database = await runtime.getD1Database('DB'); await database.batch(SCHEMA_STATEMENTS.map(sql => database.prepare(sql)));
  await runProjectsFlow(d1Executor(database));
  process.stdout.write('PASS: workerd D1 lists projects with counts, and a rename moves every issue and memory in one write, merges into an existing project, keeps ids, refuses an agent, and writes nothing when it fails\n');
} finally { await runtime.dispose(); }
