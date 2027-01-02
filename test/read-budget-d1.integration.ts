// Counts the rows that workerd D1 reads for the operations agents repeat, because D1 limits rows read a day and a full scan grows with the store.
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { d1Executor } from '../src/service/d1.ts';
import type { D1DatabaseLike } from '../src/service/d1.ts';
import { executeOperation, parseOperation } from '../src/records/index.ts';
import { projectDirectory } from '../src/service/ui/project-picker.ts';
import { departmentReports } from '../src/service/ui/reports.ts';
import { readFileSync } from 'node:fs';
import { SCHEMA_STATEMENTS, schemaUpgradeStatements } from '../src/records/persistence/persistence.ts';
import { SCHEMA_V13_STATEMENTS } from '../src/records/persistence/schema-v13.ts';

const modulePath = process.argv[2];
const { Miniflare } = await import(modulePath ? pathToFileURL(modulePath).href : 'miniflare');
const runtime = new Miniflare({ workers: [{ config: { name: 'read-budget-test', compatibilityDate: '2026-09-25',
  manifest: { mainModule: 'index.js', modules: { 'index.js': { type: 'esm', contents: 'export default { fetch() { return new Response(null); } }' } } },
  env: { FRESH: { type: 'd1', name: 'read-budget-fresh' }, UPGRADED: { type: 'd1', name: 'read-budget-upgraded' } } } }] });

type Metered = { results: unknown[]; meta: { rows_read: number } };
type Statement = { bind(...values: unknown[]): Statement; all(): Promise<Metered> };
type Database = { prepare(sql: string): Statement; batch(statements: Statement[]): Promise<Metered[]> };

const others = 400;
const actor = { id: 'access:owner', kind: 'human' } as const;

async function fill(database: Database, incarnation: string): Promise<void> {
  const issue = "INSERT INTO issues(id,sort_key,tool,project,body,status,type,priority,labels_json,created_at,created_by,updated_at,updated_by) SELECT 'pd-'||n, 'pd-'||printf('%016d',n), 'pd', CASE WHEN n <= 3 THEN 'small' ELSE 'large' END, 'body', 'open', 'task', 2, '[]', '2026-01-01T00:00:00.000Z', 'old', '2026-01-01T00:00:00.000Z', 'old' FROM (WITH RECURSIVE c(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM c WHERE n < ?) SELECT n FROM c)";
  const receipt = "INSERT INTO claim_requests(request_id,actor,payload,issue_id,incarnation,session_id,agent_label,generation,revision,acquired_at,changed_at,expires_at,released_at,created_at,outcome) SELECT printf('00000000-0000-4000-8000-%012d',n), 'old', '{\"op\":\"claim_report\",\"kind\":\"working\",\"text\":\"old\"}', 'pd-'||n, ?, printf('00000000-0000-4000-9000-%012d',n), NULL, 1, 2, 1, 1, 2, NULL, 1, 'renewed' FROM (WITH RECURSIVE c(n) AS (SELECT 4 UNION ALL SELECT n+1 FROM c WHERE n < ?) SELECT n FROM c)";
  await database.prepare(issue).bind(others).all();
  await database.prepare(receipt).bind(incarnation, others).all();
}

/** Passes every call through and adds up the rows that D1 says it read. */
function metered(database: Database): { db: D1DatabaseLike; rowsRead(): number } {
  let rows = 0;
  const inner = new WeakMap<object, Statement>();
  const count = (result: Metered) => { rows += result.meta.rows_read; return result; };
  const wrap = (statement: Statement): Statement => {
    const wrapped: Statement = { bind: (...values) => wrap(statement.bind(...values)), all: async () => count(await statement.all()) };
    inner.set(wrapped, statement);
    return wrapped;
  };
  const db = { prepare: (sql: string) => wrap(database.prepare(sql)),
    batch: async (statements: Statement[]) => (await database.batch(statements.map(statement => inner.get(statement) ?? statement))).map(count) };
  return { db: db as unknown as D1DatabaseLike, rowsRead: () => rows };
}

async function rowsReadBy(database: Database, operation: Record<string, unknown>): Promise<{ rows: number; result: Record<string, unknown> }> {
  const meter = metered(database);
  const result = await executeOperation(d1Executor(meter.db), parseOperation(operation), actor) as unknown as Record<string, unknown>;
  return { rows: meter.rowsRead(), result };
}

try {
  const fresh = await runtime.getD1Database('FRESH') as Database;
  await fresh.batch(SCHEMA_STATEMENTS.map(sql => fresh.prepare(sql)));
  const upgraded = await runtime.getD1Database('UPGRADED') as Database;
  await upgraded.batch(SCHEMA_V13_STATEMENTS.map(sql => upgraded.prepare(sql)));
  const incarnationOf = async (database: Database) => (await database.prepare('SELECT incarnation FROM memory_store_identity').all()).results[0] as { incarnation: string };
  await fill(fresh, (await incarnationOf(fresh)).incarnation);
  await fill(upgraded, (await incarnationOf(upgraded)).incarnation);

  const before = await rowsReadBy(upgraded, { op: 'show', id: 'pd-1' });
  assert.ok(before.rows > others, `schema 13 read ${before.rows} rows to show one issue, so this fixture can tell a scan from a search`);
  await upgraded.batch(schemaUpgradeStatements(13).map(sql => upgraded.prepare(sql)));
  const schema = "SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' ORDER BY name";
  assert.deepEqual((await upgraded.prepare(schema).all()).results, (await fresh.prepare(schema).all()).results);

  for (const database of [fresh, upgraded]) {
    const { incarnation } = await incarnationOf(database);
    const budget = 60;
    const within = async (name: string, operation: Record<string, unknown>) => {
      const { rows, result } = await rowsReadBy(database, operation);
      assert.ok(rows <= budget, `${name} read ${rows} rows in a store of ${others} issues and receipts; the budget is ${budget}`);
      return result;
    };
    await within('show', { op: 'show', id: 'pd-1' });
    await within('claim_show', { op: 'claim_show', issue_id: 'pd-1' });
    const listed = await within('list by project', { op: 'list', project: 'small' });
    assert.deepEqual((listed.issues as { id: string }[]).map(issue => issue.id), ['pd-1', 'pd-2', 'pd-3']);
    await within('search by project', { op: 'search', project: 'small', query: 'absent' });
    const ready = await within('ready by project', { op: 'dependency_worklist', state: 'ready', project: 'small' });
    assert.deepEqual((ready.issues as { id: string }[]).map(issue => issue.id), ['pd-1', 'pd-2', 'pd-3']);
    await within('claim_acquire', { op: 'claim_acquire', issue_id: 'pd-1', incarnation, session_id: crypto.randomUUID(), request_id: crypto.randomUUID() });
    // Rooms are absent above, so that claim never looks up a session. A store with rooms must still stay inside the budget when many sessions exist.
    for (const file of ['agent-rooms', 'team-retirement', 'room-projects']) {
      const sql = readFileSync(new URL(`../migrations/${file}.sql`, import.meta.url), 'utf8');
      await database.batch((file === 'room-projects' ? sql.trim().split(/;\s*\n\s*\n/) : sql.split(';')).filter(part => part.trim()).map(part => database.prepare(part)));
    }
    const registered = '00000000-0000-4000-8000-000000000001';
    await database.prepare("INSERT INTO agent_tags(project,name,kind,last_check) VALUES ('small','dev','grok',1)").all();
    await database.prepare('INSERT INTO agent_sessions(project,actor,session_id,name) VALUES (?,?,?,?)').bind('small', actor.id, registered, 'dev').all();
    const crowd = "INSERT INTO agent_tags(project,name,kind,last_check) SELECT 'large', 'n'||n, 'grok', 1 FROM (WITH RECURSIVE c(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM c WHERE n < ?) SELECT n FROM c)";
    await database.prepare(crowd).bind(others).all();
    await database.prepare("INSERT INTO agent_sessions(project,actor,session_id,name) SELECT 'large', 'access:other', printf('00000000-0000-4000-8000-%012d', id), name FROM agent_tags WHERE project='large'").all();
    await within('claim_acquire with rooms', { op: 'claim_acquire', issue_id: 'pd-2', incarnation, session_id: registered, request_id: crypto.randomUUID() });
    const activity = await database.prepare("SELECT last_check FROM agent_tags WHERE project='small' AND name='dev'").all();
    assert.ok(Number((activity.results[0] as {last_check:number}).last_check)>1);
    // The team board reads the roles of one project and the issues their labels own. It must not scan the other project's issues.
    await rowsReadBy(database, { op: 'role_put', project: 'small', slug: 'lead', title: 'Lead', charter: 'Keep the plan current.', request_id: crypto.randomUUID() });
    const team = await within('role_list by project', { op: 'role_list', project: 'small' });
    assert.deepEqual(((team.team as { roles: { slug: string }[] }).roles).map(row => row.slug), ['lead']);
    // Every page lists the projects in its menu. Closed issues, which are most of a store, must stay unread.
    await database.prepare("UPDATE issues SET status='closed' WHERE project='large'").all();
    await database.prepare("UPDATE issues SET updated_at='2026-01-02T00:00:00.000Z' WHERE id IN ('pd-2',?)").bind('pd-'+others).all();
    const menu = metered(database), projects = await projectDirectory(d1Executor(menu.db));
    assert.deepEqual(projects.map(({name,archived,tools,unfinished,updated}) => [name,archived,tools,unfinished,updated]),
      [['small',false,'pd',3,'2026-01-02T00:00:00.000Z'],['large',true,'pd',0,'2026-01-02T00:00:00.000Z']]);
    assert.ok(menu.rowsRead() <= 120, `the project list read ${menu.rowsRead()} rows in a store of ${others} issues`);
  }
  // A department's page shows a few reports. Two hundred in a week must not each be compared with all the others.
  for (const file of ['pd-run', 'role-mission', 'mission-signals', 'mission-distance']) {
    const sql = readFileSync(new URL(`../migrations/${file}.sql`, import.meta.url), 'utf8');
    await fresh.batch(sql.match(/CREATE TRIGGER[^]*?\nEND;|[^;]*\S[^;]*;/g)!.map(part => fresh.prepare(part)));
  }
  await fresh.batch([
    "INSERT INTO board_roles(project,role,parent,purpose,mission) VALUES ('small','Lead',NULL,'Lead','Ship')",
    "INSERT INTO board_members(joined,project,role,agent,actor,session_id) SELECT 1,a.project,'Lead',a.id,s.actor,s.session_id FROM agent_tags a JOIN agent_sessions s ON s.project=a.project AND s.name=a.name WHERE a.project='small'",
  ].map(sql => fresh.prepare(sql)));
  const signals = 200;
  await fresh.prepare(`INSERT INTO mission_signals(project,role,leader,membership,mission,signal,progress,evidence,reported,active,percent,target)
    SELECT 'small','Lead',(SELECT id FROM agent_tags WHERE project='small'),1,'Ship','blue','Step '||n,'Run',?-(${signals}-n)*2400000,1,n%100,'All'
    FROM (WITH RECURSIVE c(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM c WHERE n < ${signals}) SELECT n FROM c)`).bind(Date.now()).all();
  const page = metered(fresh), reported = await departmentReports(d1Executor(page.db), 'small', 'Lead', 'Asia/Tokyo', '');
  assert.match(reported.progress, /<b>0%<\/b>/);
  assert.match(reported.earlier, /Step 199[^]*Step 198/);
  process.stdout.write(`a department's reports: ${page.rowsRead()} rows for ${signals} reports\n`);
  assert.ok(page.rowsRead() <= 2000, `a department's reports read ${page.rowsRead()} rows for ${signals} reports`);
  process.stdout.write('PASS: workerd D1 shows, claims, lists, searches, ranks ready work, and reads one team board in one project without reading the rest of the store, on a fresh schema 16 and on an upgrade from 13\n');
} finally { await runtime.dispose(); }
