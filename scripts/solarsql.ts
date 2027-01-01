// Derives analysis DDL from the initialized schema; it never opens a user's store.
import { DatabaseSync } from 'node:sqlite';
import { spawnSync } from 'node:child_process';
import { readFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SCHEMA_SQL } from '../src/records/persistence/persistence.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const args = process.argv.slice(2);
if (args.length > 1 || (args.length === 1 && args[0] !== '--check')) throw new Error('Usage: node scripts/solarsql.ts [--check]');
const directory = mkdtempSync(join(tmpdir(), 'polylinedb-sql-'));
const database = new DatabaseSync(':memory:');
try {
  database.exec(SCHEMA_SQL);
  const ddl = database.prepare("SELECT sql FROM sqlite_schema WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY rowid").all();
  const schema = join(directory, 'schema.sql');
  writeFileSync(schema, ddl.map(row => row.sql).join(';\n') + ';\n');
  // Compile every projection from the same predicates, cursor and index-specific filters.
  const reads: Record<string,string> = JSON.parse(readFileSync(join(root,'src/records/store/issue-queries.json'),'utf8'));
  // Skip leading ECMAScript whitespace, including blank lines, before stripping heading markers.
  const brief = `issues.id, issues.status, issues.priority, issues.labels_json, issues.updated_at,
    CAST(substr(ltrim(ltrim(ltrim(issues.body, char(9,10,11,12,13,32,160,5760,8192,8193,8194,8195,8196,8197,8198,8199,8200,8201,8202,8232,8233,8239,8287,12288,65279)), '#'), ' ' || char(9)),1,120) AS TEXT) AS heading,
    (SELECT CAST(coalesce(c.agent_label,c.actor) AS TEXT) FROM issue_claims c JOIN memory_store_identity s
      ON s.singleton=1 AND s.incarnation=c.incarnation WHERE c.issue_id=issues.id
      AND c.released_at IS NULL AND c.expires_at>unixepoch()) AS claim_holder`;
  for (const key of ['list','listByProject','listByTool','listByScope','listByStatus','dependencyWorklist','dependencyWorklistByProject']) {
    const sql = reads[key];
    if (!sql.startsWith('SELECT issues.* FROM issues ') || !sql.endsWith(' ORDER BY sort_key LIMIT :limit'))
      throw new Error('Review compact projections for ' + key);
    reads[key+'Brief'] = sql.replace('issues.*',brief);
    reads[key+'Counts'] = sql.replace('issues.*','status, priority, CAST(count(*) AS INTEGER) AS total')
      .replace(' ORDER BY sort_key LIMIT :limit',' GROUP BY status, priority ORDER BY status, priority');
  }
  const catalog = join(directory,'issue-queries.json');
  writeFileSync(catalog, JSON.stringify(reads));
  const result = spawnSync(process.execPath, [join(root, 'node_modules/solarsql/dist/build/cli.js'), 'analyze', schema,
    catalog, '--out', join(root, "src/records/store/solarsql.generated.ts"), ...args], { cwd: root, encoding: 'utf8' });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    process.stderr.write(result.stderr + result.stdout);
    process.exitCode = result.status ?? 1;
  } else {
    process.stdout.write(`solarsql queries ${args.length ? 'current' : 'generated'}\n`);
  }
} finally {
  database.close();
  rmSync(directory, { recursive: true, force: true });
}
