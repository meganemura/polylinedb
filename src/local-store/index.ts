// Owns local database paths and transactions; record rules belong to records.
import { DatabaseSync } from 'node:sqlite';
import { node, UnsupportedRuntimeError } from 'solarsql/node';
import { createHash } from 'node:crypto';
import { closeSync, existsSync, lstatSync, mkdirSync, openSync, realpathSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { commentRow, issueRow, starRow, storedCommentRow } from "../records/persistence/persistence.ts";
import { PolylinedbError } from "../records/index.ts";
import type { SqlExecutor, SqlStatement } from "../records/persistence/persistence.ts";
import { fields, SCHEMA_SQL, SCHEMA_VERSION, SCHEMA_V2_SQL, SCHEMA_V3_SQL, SCHEMA_V4_SQL, SCHEMA_V5_SQL, SCHEMA_V6_SQL, SCHEMA_V7_SQL, SCHEMA_V8_SQL, SCHEMA_V9_SQL, SCHEMA_V10_SQL, SCHEMA_V11_SQL, SCHEMA_V12_SQL, SCHEMA_V13_SQL, SCHEMA_V14_SQL, SCHEMA_V15_SQL, SCHEMA_V16_SQL, schemaUpgradeStatements, ROTATE_MEMORY_IDENTITY_SQL } from "../records/persistence/persistence.ts";
import { canonicalSnapshot, parseSnapshot, convertSnapshotV2, convertSnapshotV3, convertSnapshotV4, convertSnapshotV5, convertSnapshotV6, convertSnapshotV7, convertSnapshotV8, convertSnapshotV9, convertSnapshotV10, convertSnapshotV11, convertSnapshotV12, convertSnapshotV13, discoveryRow, holdRow, issueKeyRow, itemRow, projectMoveRow, roleRequestRow, roleRow, storedHoldColumns, storedItemColumns, teamWorkStateRow, teamRequestRow, teamKnowledgeRow, teamNotificationRow, teamReadCursorRow, teamOpReceiptRow, teamRequestSortKey, teamKnowledgeSortKey } from "../records/persistence/persistence.ts";
import { claimRow, claimRequestRow } from '../records/persistence/persistence.ts';
import type { Snapshot, SnapshotImport } from "../records/persistence/persistence.ts";
import { issueSortKey } from "../records/persistence/persistence.ts";
import { memoryRow, memorySortKey } from "../records/persistence/persistence.ts";

import { reportDatabase } from './flow-report.ts';
export { reportDatabase, readyHistory, type ReadyObservation, type FlowSample } from './flow-report.ts';

export function localReport(location: StoreLocation, project: string, from: number, until: number, observations: readonly unknown[]) {
  try {
    const { database_path } = approvedPath(location);
    if (!existsSync(database_path)) throw new PolylinedbError('uninitialized_store', 'Run init for this data directory first', 400);
    const database = readOnly(database_path);
    try {
      database.exec('BEGIN');
      if (schemaVersion(database) === 'empty') throw new PolylinedbError('uninitialized_store', 'Run init for this data directory first', 400);
      return reportDatabase(database,project,from,until,observations);
    } finally { database.close(); }
  } catch (error) { rethrow(error); }
}

export type LocalStore = { db: SqlExecutor; exportSnapshot(): Snapshot; importSnapshot(snapshot: Snapshot): SnapshotImport; close(): void };

type StoreLocation = { directory: string; cwd?: string };
const fail = (message: string, details?: unknown): never => { throw new PolylinedbError('invalid_data_directory', message, 400, details); };
const busyTimeoutMs = 5000;
function sqliteBusy(error: unknown): boolean {
  if (!(error instanceof Error) || !('code' in error) || error.code !== 'ERR_SQLITE_ERROR' || !('errcode' in error)) return false;
  const errcode = error.errcode;
  return typeof errcode === 'number' && (errcode & 0xff) === 5;
}
// The CLI bootstrap refuses these runtimes first; a library caller of openStore reaches solarsql's check.
function rethrow(error: unknown): never {
  if (error instanceof UnsupportedRuntimeError) throw new PolylinedbError('unsupported_runtime', error.message, 500, { solarsql_code: error.code });
  if (sqliteBusy(error)) throw new PolylinedbError('store_busy', 'The local database is busy. Retry the command.', 503);
  throw error;
}
function readOnly(path: string): DatabaseSync {
  return new DatabaseSync(path, { readOnly: true, timeout: busyTimeoutMs });
}

function canonical(path: string): string {
  if (existsSync(path)) return realpathSync(path);
  // lstat also detects dangling symlinks, which must not become a path bypass.
  try { if (lstatSync(path).isSymbolicLink()) fail('The data path contains a dangling symlink'); }
  catch (error) { if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error; }
  const parent = dirname(path);
  if (parent === path) return path;
  return join(canonical(parent), relative(parent, path));
}
function inside(path: string, root: string): boolean {
  const suffix = relative(root, path);
  return suffix === '' || (suffix !== '..' && !suffix.startsWith(`..${sep}`) && !isAbsolute(suffix));
}
function repository(path: string): string | undefined {
  for (let current = path; ; current = dirname(current)) {
    if (existsSync(join(current, '.git'))) return current;
    if (dirname(current) === current) return undefined;
  }
}
function approvedPath({ directory, cwd = process.cwd() }: StoreLocation): { directory: string; database_path: string } {
  if (typeof directory !== 'string' || !isAbsolute(directory)) return fail('An absolute data directory is required');
  const workDirectory = canonical(resolve(cwd));
  const destination = canonical(directory);
  const workRepository = repository(workDirectory);
  const repositoryBoundaryMessage = 'The data directory must be outside the working directory and Git repositories';
  if (inside(destination, workDirectory)) return fail(repositoryBoundaryMessage, { rule: 'working_directory' });
  if ((workRepository && inside(destination, workRepository)) || repository(destination)) return fail(repositoryBoundaryMessage, { rule: 'git_repository' });
  if (existsSync(destination) && !statSync(destination).isDirectory()) return fail('The data directory is not a directory');
  if (existsSync(destination) && (statSync(destination).mode & 0o077) !== 0) return fail('Use a private data directory with mode 0700');
  const database_path = join(destination, 'polylinedb.sqlite');
  try {
    const stat = lstatSync(database_path);
    if (stat.isSymbolicLink() || !stat.isFile() || stat.nlink !== 1) return fail('The database must be a regular file without links');
    if ((stat.mode & 0o077) !== 0) return fail('The database must have mode 0600');
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
  }
  return { directory: destination, database_path };
}
function schemaVersion(database: DatabaseSync): 'empty' | 'current' {
  const tables = database.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all();
  if (tables.length === 0) return 'empty';
  if (!tables.some((table) => table.name === 'schema_version')) throw new PolylinedbError('invalid_store', 'Database has no polylinedb schema version', 500);
  const rows = database.prepare('SELECT version FROM schema_version').all();
  if (rows.length !== 1 || rows[0]?.version !== SCHEMA_VERSION) {
    throw new PolylinedbError('unsupported_schema', 'Database schema version is unsupported', 409, { supported: SCHEMA_VERSION, actual: rows.map((row) => row.version) });
  }
  if (['issues', 'comments', 'counters', 'requests', 'memories', 'memory_counters', 'memory_requests', 'memory_store_identity', 'project_memory_revisions', 'dependencies', 'dependency_revisions', 'dependency_requests', 'issue_claims', 'claim_requests', 'change_events', 'change_writer', 'land_order', 'land_order_revisions', 'land_order_requests', 'issue_resources', 'resource_revisions', 'resource_requests', 'stars', 'issue_items', 'issue_discoveries', 'project_moves', 'issue_keys', 'roles', 'role_requests', 'role_holds', 'team_work_state', 'team_request_counters', 'team_requests', 'team_knowledge_counters', 'team_knowledge', 'team_notifications', 'team_read_cursors', 'team_op_receipts'].some(name => !tables.some(table => table.name === name))) {
    throw new PolylinedbError('invalid_store', 'Database schema is incomplete', 500);
  }
  return 'current';
}
function verifyExisting(path: string, allowEmpty: boolean): void {
  const database = readOnly(path);
  try {
    if (schemaVersion(database) === 'empty' && !allowEmpty) throw new PolylinedbError('uninitialized_store', 'Run init for this data directory first', 400);
  } finally { database.close(); }
}
function connect(path: string): DatabaseSync {
  const database = new DatabaseSync(path);
  try {
    database.exec(`PRAGMA foreign_keys = ON; PRAGMA busy_timeout = ${busyTimeoutMs};`);
    return database;
  } catch (error) { database.close(); throw error; }
}

const retiredTables = ['issues', 'comments', 'counters', 'requests', 'memories', 'memory_counters', 'memory_requests',
  'memory_store_identity', 'project_memory_revisions', 'dependencies', 'dependency_revisions', 'dependency_requests', 'issue_claims', 'claim_requests',
  'land_order', 'land_order_revisions', 'land_order_requests', 'issue_resources', 'resource_revisions', 'resource_requests', 'stars', 'issue_items', 'issue_discoveries', 'project_moves', 'issue_keys', 'roles', 'role_requests', 'role_holds',
  'team_work_state', 'team_request_counters', 'team_requests', 'team_knowledge_counters', 'team_knowledge', 'team_notifications', 'team_read_cursors', 'team_op_receipts'] as const;
const retiredOperations = ['INSERT', 'UPDATE', 'DELETE'] as const;
function retiredConnection(database: DatabaseSync, error: unknown): string | undefined {
  if (!database.isTransaction || !(error instanceof Error) || !('code' in error) || error.code !== 'ERR_SQLITE_ERROR' ||
    !('errcode' in error) || error.errcode !== 1811) return undefined;
  const match = /^This local database is retired\. Use cloud connection ([a-z][a-z0-9_-]{0,63})\.$/.exec(error.message);
  const connectionName = match?.[1];
  if (!connectionName) return undefined;
  let rows: Record<string, unknown>[];
  try {
    rows = database.prepare("SELECT name, tbl_name, sql FROM sqlite_master WHERE type = 'trigger' AND name GLOB 'polylinedb_retired_*'").all();
  } catch { return undefined; }
  const version = database.prepare('SELECT version FROM schema_version').get()?.version;
  const tables = version === 2 ? retiredTables.slice(0, 4) : version === 3 ? retiredTables.slice(0, 7) : version === 4 ? retiredTables.slice(0, 9) : version === 5 ? retiredTables.slice(0, 12) : version === 6 || version === 7 || version === 8 ? retiredTables.slice(0, 14) : version === 9 || version === 10 ? retiredTables.slice(0, 20) : version === 11 ? retiredTables.slice(0, 21) : version === 12 ? retiredTables.slice(0, 22) : version === 13 || version === 14 ? retiredTables.slice(0, 23) : version === 15 ? retiredTables.slice(0, 25) : version === 16 ? retiredTables.slice(0, 28) : retiredTables;
  if (rows.length !== tables.length * retiredOperations.length) return undefined;
  const actual = new Map<string, { table: string; sql: string }>();
  for (const row of rows) {
    if (typeof row.name !== 'string' || typeof row.tbl_name !== 'string' || typeof row.sql !== 'string') return undefined;
    actual.set(row.name, { table: row.tbl_name, sql: row.sql });
  }
  const message = `This local database is retired. Use cloud connection ${connectionName}.`;
  for (const table of tables) for (const operation of retiredOperations) {
    const name = `polylinedb_retired_${table}_${operation.toLowerCase()}`;
    const sql = `CREATE TRIGGER "${name}" BEFORE ${operation} ON "${table}" BEGIN SELECT RAISE(ABORT, '${message}'); END`;
    const trigger = actual.get(name);
    if (!trigger || trigger.table !== table || trigger.sql !== sql) return undefined;
  }
  return connectionName;
}
function historicalRetirement(database: DatabaseSync): string | undefined {
  const rows = database.prepare("SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name GLOB 'polylinedb_retired_*'").all();
  const sql = rows[0]?.sql;
  if (typeof sql !== 'string') return undefined;
  const match = /This local database is retired\. Use cloud connection ([a-z][a-z0-9_-]{0,63})\./.exec(sql);
  if (!match?.[1]) return undefined;
  const error = Object.assign(new Error(`This local database is retired. Use cloud connection ${match[1]}.`), { code: 'ERR_SQLITE_ERROR', errcode: 1811 });
  return retiredConnection(database, error);
}
function rollbackWrite(database: DatabaseSync, error: unknown): never {
  const connectionName = retiredConnection(database, error);
  try { database.exec('ROLLBACK'); } catch { throw error; }
  if (connectionName !== undefined) throw new PolylinedbError('store_retired', `This local database is retired. Use cloud connection ${connectionName}.`, 409);
  throw error;
}

// The exact DDL each older schema version stored, which an upgrade or a historical export requires before it reads.
const legacySchemas = { 2: SCHEMA_V2_SQL, 3: SCHEMA_V3_SQL, 4: SCHEMA_V4_SQL, 5: SCHEMA_V5_SQL, 6: SCHEMA_V6_SQL, 7: SCHEMA_V7_SQL, 8: SCHEMA_V8_SQL, 9: SCHEMA_V9_SQL, 10: SCHEMA_V10_SQL, 11: SCHEMA_V11_SQL, 12: SCHEMA_V12_SQL, 13: SCHEMA_V13_SQL, 14: SCHEMA_V14_SQL, 15: SCHEMA_V15_SQL, 16: SCHEMA_V16_SQL } as const;
type LegacyVersion = keyof typeof legacySchemas;
function legacyVersion(rows: readonly Record<string, unknown>[]): LegacyVersion | undefined {
  const version = rows.length === 1 ? rows[0]?.version : undefined;
  return ([2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16] as const).find(known => known === version);
}

export function initializeStore(location: StoreLocation): { database_path: string } {
  try { return initializeApproved(location); }
  catch (error) { rethrow(error); }
}
function initializeApproved(location: StoreLocation): { database_path: string } {
  const approved = approvedPath(location);
  if (existsSync(approved.database_path)) verifyExisting(approved.database_path, true);
  mkdirSync(approved.directory, { recursive: true, mode: 0o700 });
  try { closeSync(openSync(approved.database_path, 'wx', 0o600)); }
  catch (error) { if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error; }
  approvedPath(location);
  const database = connect(approved.database_path);
  try {
    database.exec('BEGIN IMMEDIATE');
    try {
      if (schemaVersion(database) === 'empty') database.exec(SCHEMA_SQL);
      database.exec('COMMIT');
    } catch (error) { database.exec('ROLLBACK'); throw error; }
  } finally { database.close(); }
  return { database_path: approved.database_path };
}

export function upgradeStore(location: StoreLocation): { result: 'upgraded' | 'already_current'; version: number; database_path: string } {
  try { return upgradeApproved(location); }
  catch (error) { rethrow(error); }
}
function upgradeApproved(location: StoreLocation): { result: 'upgraded' | 'already_current'; version: number; database_path: string } {
  const { database_path } = approvedPath(location);
  if (!existsSync(database_path)) throw new PolylinedbError('uninitialized_store', 'Initialize this store first', 400);
  const database = connect(database_path);
  const reference = new DatabaseSync(':memory:');
  try {
    database.exec('BEGIN IMMEDIATE');
    try {
      const versions = database.prepare('SELECT version FROM schema_version').all();
      const retired = historicalRetirement(database);
      if (retired !== undefined) throw new PolylinedbError('store_retired', `This local database is retired. Use cloud connection ${retired}.`, 409);
      if (versions.length === 1 && versions[0]?.version === SCHEMA_VERSION) {
        schemaVersion(database);
        database.exec('COMMIT');
        return { result: 'already_current', version: SCHEMA_VERSION, database_path };
      }
      const previous = legacyVersion(versions);
      if (previous === undefined) throw new PolylinedbError('unsupported_schema', 'Only schemas 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15 and 16 can be upgraded', 409);
      reference.exec(legacySchemas[previous]);
      const sql = "SELECT type,name,tbl_name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY name";
      if (JSON.stringify(database.prepare(sql).all()) !== JSON.stringify(reference.prepare(sql).all())) throw new PolylinedbError('invalid_store', `Upgrade requires the canonical schema ${previous}`, 409);
      database.exec(schemaUpgradeStatements(previous).join(';\n') + ';');
      database.exec('COMMIT');
      return { result: 'upgraded', version: SCHEMA_VERSION, database_path };
    } catch (error) { database.exec('ROLLBACK'); throw error; }
  } finally { reference.close(); database.close(); }
}

export function openStore(location: StoreLocation): LocalStore {
  try { return openApproved(location); }
  catch (error) { rethrow(error); }
}
function openApproved(location: StoreLocation): LocalStore {
  const { database_path } = approvedPath(location);
  if (!existsSync(database_path)) throw new PolylinedbError('uninitialized_store', 'Run init for this data directory first', 400);
  verifyExisting(database_path, false);
  const database = connect(database_path);
  const sqliteReads = node(database);
  const db: SqlExecutor = {
    reads: { async all(query, ...params) {
      try { return await sqliteReads.all(query, ...params); }
      catch (error) { rethrow(error); }
    } },
    async batch(statements: readonly SqlStatement[]) {
      try {
        database.exec('BEGIN IMMEDIATE');
        try {
          const results = statements.map(({ sql, params }) => ({ rows: database.prepare(sql).all(...params) }));
          database.exec('COMMIT');
          return results;
        } catch (error) { rollbackWrite(database, error); }
      } catch (error) { rethrow(error); }
    },
  };
  const readSnapshot = (): Snapshot => { const currentKeys = new Map(database.prepare('SELECT key, issue_id FROM issue_keys WHERE current = 1').all().map(row => [String(row.issue_id), String(row.key)])); return parseSnapshot({
    format: 'polylinedb.snapshot', version: 14,
    issues: database.prepare('SELECT * FROM issues').all().map(row => {
      const issue = issueRow(row);
      const split = issue.id.lastIndexOf('.');
      if (row.parent_id !== (split < 0 ? null : issue.id.slice(0, split))) throw new PolylinedbError('invalid_store', 'Stored parent does not match the issue ID', 500);
      if (row.sort_key !== issueSortKey(currentKeys.get(issue.id) ?? issue.id)) throw new PolylinedbError('invalid_store', 'Stored ordering does not match the issue key', 500);
      return issue;
    }),
    comments: database.prepare('SELECT * FROM comments').all().map(storedCommentRow),
    counters: database.prepare('SELECT scope, last_number FROM counters').all(),
    requests: database.prepare('SELECT request_id, actor, payload, issue_id FROM requests').all(),
    memories: database.prepare('SELECT * FROM memories').all().map(row => {
      const memory = memoryRow(row);
      if (row.sort_key !== memorySortKey(memory.id)) throw new PolylinedbError('invalid_store', 'Stored memory ordering differs from its ID', 500);
      return memory;
    }),
    memory_counters: database.prepare('SELECT prefix, last_number FROM memory_counters').all(),
    memory_requests: database.prepare('SELECT request_id, actor, payload, memory_id FROM memory_requests').all(),
    dependencies: database.prepare('SELECT dependent_id,blocker_id FROM dependencies').all(),
    dependency_revisions: database.prepare('SELECT dependent_id,revision FROM dependency_revisions').all(),
    dependency_requests: database.prepare('SELECT * FROM dependency_requests').all(),
    issue_claims: database.prepare('SELECT * FROM issue_claims').all().map(claimRow),
    claim_requests: database.prepare('SELECT * FROM claim_requests').all().map(claimRequestRow),
    land_order: database.prepare('SELECT later_id,earlier_id FROM land_order').all(),
    land_order_revisions: database.prepare('SELECT later_id,revision FROM land_order_revisions').all(),
    land_order_requests: database.prepare('SELECT * FROM land_order_requests').all(),
    issue_resources: database.prepare('SELECT * FROM issue_resources').all(),
    resource_revisions: database.prepare('SELECT issue_id,revision FROM resource_revisions').all(),
    resource_requests: database.prepare('SELECT * FROM resource_requests').all(),
    stars: database.prepare('SELECT * FROM stars').all().map(starRow),
    issue_items: database.prepare('SELECT * FROM issue_items').all().map(row => ({ ...itemRow(row), request_id: String(row.request_id) })),
    issue_discoveries: database.prepare('SELECT issue_id, discovered_from FROM issue_discoveries').all().map(discoveryRow),
    project_moves: database.prepare('SELECT * FROM project_moves').all().map(projectMoveRow),
    issue_keys: database.prepare('SELECT * FROM issue_keys').all().map(issueKeyRow),
    roles: database.prepare('SELECT * FROM roles').all().map(roleRow),
    role_requests: database.prepare('SELECT * FROM role_requests').all().map(roleRequestRow),
    role_holds: database.prepare('SELECT * FROM role_holds').all().map(row => ({ ...holdRow(row), payload: String(row.payload) })),
    team_work_state: database.prepare('SELECT * FROM team_work_state').all().map(teamWorkStateRow),
    team_request_counters: database.prepare('SELECT prefix, last_number FROM team_request_counters').all(),
    team_requests: database.prepare('SELECT * FROM team_requests').all().map(teamRequestRow),
    team_knowledge_counters: database.prepare('SELECT prefix, last_number FROM team_knowledge_counters').all(),
    team_knowledge: database.prepare('SELECT * FROM team_knowledge').all().map(teamKnowledgeRow),
    team_notifications: database.prepare('SELECT * FROM team_notifications').all().map(teamNotificationRow),
    team_read_cursors: database.prepare('SELECT * FROM team_read_cursors').all().map(teamReadCursorRow),
    team_op_receipts: database.prepare('SELECT * FROM team_op_receipts').all().map(teamOpReceiptRow),
  }); };
  return {
    db,
    exportSnapshot() {
      try {
        database.exec('BEGIN');
        try { const snapshot = readSnapshot(); database.exec('COMMIT'); return snapshot; }
        catch (error) { database.exec('ROLLBACK'); throw error; }
      } catch (error) { rethrow(error); }
    },
    importSnapshot(input) {
      try { return importApproved(input); }
      catch (error) { rethrow(error); }
      function importApproved(input: Snapshot): SnapshotImport {
      const snapshot = parseSnapshot(input);
      const canonical = canonicalSnapshot(snapshot);
      const summary = { issues: snapshot.issues.length, comments: snapshot.comments.length, memories: snapshot.memories.length, dependencies: snapshot.dependencies.length, dependency_revisions: snapshot.dependency_revisions.length, dependency_requests: snapshot.dependency_requests.length, issue_claims: snapshot.issue_claims.length, claim_requests: snapshot.claim_requests.length,
        land_order: snapshot.land_order.length, land_order_requests: snapshot.land_order_requests.length,
        issue_resources: snapshot.issue_resources.length, resource_requests: snapshot.resource_requests.length, stars: snapshot.stars.length, issue_items: snapshot.issue_items.length, issue_discoveries: snapshot.issue_discoveries.length, project_moves: snapshot.project_moves.length, issue_keys: snapshot.issue_keys.length, roles: snapshot.roles.length, role_requests: snapshot.role_requests.length, role_holds: snapshot.role_holds.length,
        team_work_state: snapshot.team_work_state.length, team_requests: snapshot.team_requests.length, team_knowledge: snapshot.team_knowledge.length, team_notifications: snapshot.team_notifications.length, team_read_cursors: snapshot.team_read_cursors.length, team_op_receipts: snapshot.team_op_receipts.length,
        sha256: createHash('sha256').update(canonical).digest('hex') };
      database.exec('BEGIN IMMEDIATE');
      try {
        const existing = readSnapshot();
        if (canonicalSnapshot(existing) === canonical) {
          database.exec('COMMIT');
          return { result: 'already_present', ...summary };
        }
        if (existing.issues.length || existing.comments.length || existing.counters.length || existing.requests.length || existing.memories.length || existing.memory_counters.length || existing.memory_requests.length || existing.dependencies.length || existing.dependency_revisions.length || existing.dependency_requests.length || existing.issue_claims.length || existing.claim_requests.length || existing.land_order.length || existing.land_order_revisions.length || existing.land_order_requests.length || existing.issue_resources.length || existing.resource_revisions.length || existing.resource_requests.length || existing.stars.length || existing.issue_items.length || existing.issue_discoveries.length || existing.project_moves.length || existing.issue_keys.length || existing.roles.length || existing.role_requests.length || existing.role_holds.length || existing.team_work_state.length || existing.team_request_counters.length || existing.team_requests.length || existing.team_knowledge_counters.length || existing.team_knowledge.length || existing.team_notifications.length || existing.team_read_cursors.length || existing.team_op_receipts.length) throw new PolylinedbError('destination_not_empty', 'Snapshot import requires an empty store or identical contents', 409);
        database.exec(ROTATE_MEMORY_IDENTITY_SQL);
        const columns = ['id', 'parent_id', 'sort_key', ...fields.map(field => field === 'labels' ? 'labels_json' : field), ...fields.map(field => `${field}_v`), 'created_at', 'created_by', 'updated_at', 'updated_by', 'closed_at', 'closed_by'];
        const insertIssue = database.prepare(`INSERT INTO issues (${columns.join(',')}) VALUES (${columns.map(() => '?').join(',')})`);
        const currentKeys = new Map(snapshot.issue_keys.filter(key => key.current).map(key => [key.issue_id, key.key]));
        const issues = [...snapshot.issues].sort((a, b) => a.id.split('.').length - b.id.split('.').length);
        for (const issue of issues) {
          const split = issue.id.lastIndexOf('.');
          insertIssue.run(issue.id, split < 0 ? null : issue.id.slice(0, split), issueSortKey(currentKeys.get(issue.id) ?? issue.id), ...fields.map(field => field === 'labels' ? JSON.stringify(issue.labels) : issue[field]), ...fields.map(field => issue.versions[field]), issue.created_at, issue.created_by, issue.updated_at, issue.updated_by, issue.closed_at, issue.closed_by);
        }
        // Snapshot order puts a reply after its target, which the reply trigger requires.
        const insertComment = database.prepare('INSERT INTO comments (id, issue_id, body, created_at, created_by, version, updated_at, updated_by, handle, via, reply_to) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
        for (const comment of snapshot.comments) insertComment.run(comment.id, comment.issue_id, comment.body, comment.created_at, comment.created_by, comment.version, comment.updated_at, comment.updated_by, comment.handle, comment.via, comment.reply_to);
        const insertCounter = database.prepare('INSERT INTO counters(scope, last_number) VALUES (?, ?)');
        for (const counter of snapshot.counters) insertCounter.run(counter.scope, counter.last_number);
        const insertRequest = database.prepare('INSERT INTO requests(request_id, actor, payload, issue_id) VALUES (?, ?, ?, ?)');
        for (const request of snapshot.requests) insertRequest.run(request.request_id, request.actor, request.payload, request.issue_id);
        const insertMemory = database.prepare('INSERT INTO memories(id,sort_key,project,title,body,version,created_at,created_by,updated_at,updated_by) VALUES (?,?,?,?,?,?,?,?,?,?)');
        for (const memory of snapshot.memories) insertMemory.run(memory.id, memorySortKey(memory.id), memory.project, memory.title, memory.body, memory.version, memory.created_at, memory.created_by, memory.updated_at, memory.updated_by);
        const insertMemoryCounter = database.prepare('INSERT INTO memory_counters(prefix,last_number) VALUES (?,?)');
        for (const counter of snapshot.memory_counters) insertMemoryCounter.run(counter.prefix, counter.last_number);
        const insertMemoryRequest = database.prepare('INSERT INTO memory_requests(request_id,actor,payload,memory_id) VALUES (?,?,?,?)');
        for (const request of snapshot.memory_requests) insertMemoryRequest.run(request.request_id, request.actor, request.payload, request.memory_id);
        const insertDependency = database.prepare('INSERT INTO dependencies(dependent_id,blocker_id) VALUES (?,?)');
        for (const edge of snapshot.dependencies) insertDependency.run(edge.dependent_id, edge.blocker_id);
        const updateRevision = database.prepare('UPDATE dependency_revisions SET revision = ? WHERE dependent_id = ?');
        for (const row of snapshot.dependency_revisions) updateRevision.run(row.revision, row.dependent_id);
        const insertDependencyRequest = database.prepare('INSERT INTO dependency_requests(request_id,actor,payload,dependent_id,blocker_id,result_revision,outcome,created_at) VALUES (?,?,?,?,?,?,?,?)');
        for (const row of snapshot.dependency_requests) insertDependencyRequest.run(row.request_id, row.actor, row.payload, row.dependent_id, row.blocker_id, row.result_revision, row.outcome, row.created_at);
        for (const table of ['issue_claims', 'claim_requests', 'land_order', 'land_order_revisions', 'land_order_requests', 'issue_resources', 'resource_revisions', 'resource_requests', 'stars', 'issue_discoveries', 'project_moves', 'roles', 'role_requests'] as const) for (const row of snapshot[table]) {
          const columns = Object.keys(row); const values = Object.values(row);
          database.prepare(`INSERT INTO ${table}(${columns.join(',')}) VALUES (${columns.map(() => '?').join(',')})`).run(...values);
        }
        const insertKey = database.prepare('INSERT INTO issue_keys(key, issue_id, current) VALUES (?, ?, ?)');
        for (const key of snapshot.issue_keys) insertKey.run(key.key, key.issue_id, key.current ? 1 : 0);
        for (const item of snapshot.issue_items) {
          const row = storedItemColumns(item);
          database.prepare(`INSERT INTO issue_items(${Object.keys(row).join(',')}) VALUES (${Object.keys(row).map(() => '?').join(',')})`).run(...Object.values(row));
        }
        // A hold keeps its newest report in columns, so the nested report of the snapshot is written back flat.
        for (const hold of snapshot.role_holds) {
          const row = storedHoldColumns(hold);
          database.prepare(`INSERT INTO role_holds(${Object.keys(row).join(',')}) VALUES (${Object.keys(row).map(() => '?').join(',')})`).run(...Object.values(row));
        }
        for (const table of ['team_work_state', 'team_request_counters', 'team_knowledge_counters', 'team_notifications', 'team_read_cursors', 'team_op_receipts'] as const) for (const row of snapshot[table]) {
          const columns = Object.keys(row); const values = Object.values(row);
          database.prepare(`INSERT INTO ${table}(${columns.join(',')}) VALUES (${columns.map(() => '?').join(',')})`).run(...values);
        }
        const insertTeamReq = database.prepare(`INSERT INTO team_requests(id,sort_key,project,kind,work_id,from_role,from_actor,from_session,to_role,state,body,next_step,evidence,expected_work_version,accepted_by,accepted_session,accepted_at,resolution,resolved_by,resolved_at,version,expires_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
        for (const req of snapshot.team_requests) {
          insertTeamReq.run(req.id, teamRequestSortKey(req.id), req.project, req.kind, req.work_id, req.from_role, req.from_actor, req.from_session, req.to_role, req.state, req.body, req.next_step, req.evidence, req.expected_work_version, req.accepted_by, req.accepted_session, req.accepted_at, req.resolution, req.resolved_by, req.resolved_at, req.version, req.expires_at, req.created_at, req.updated_at);
        }
        const insertTeamKnow = database.prepare(`INSERT INTO team_knowledge(id,sort_key,project,work_id,kind,status,supersedes_id,summary,reason,source_ref,created_at,created_by,updated_at,updated_by) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
        for (const k of snapshot.team_knowledge) {
          insertTeamKnow.run(k.id, teamKnowledgeSortKey(k.id), k.project, k.work_id, k.kind, k.status, k.supersedes_id, k.summary, k.reason, k.source_ref, k.created_at, k.created_by, k.updated_at, k.updated_by);
        }
        if (canonicalSnapshot(readSnapshot()) !== canonical) throw new PolylinedbError('invalid_store', 'Restored snapshot does not match the input', 500);
        database.exec('COMMIT');
        return { result: 'imported', ...summary };
      } catch (error) { rollbackWrite(database, error); }
      }
    },
    close: () => database.close(),
  };
}

export function exportHistoricalSnapshot(location: StoreLocation): Snapshot {
  try { return exportHistorical(location); }
  catch (error) { rethrow(error); }
}
function exportHistorical(location: StoreLocation): Snapshot {
  const { database_path } = approvedPath(location);
  if (!existsSync(database_path)) throw new PolylinedbError('uninitialized_store', 'Initialize this store first', 400);
  const database = readOnly(database_path);
  const reference = new DatabaseSync(':memory:');
  try {
    database.exec('BEGIN');
    const version = legacyVersion(database.prepare('SELECT version FROM schema_version').all());
    if (version === undefined) throw new PolylinedbError('unsupported_schema', 'Historical export requires schema 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15 or 16', 409);
    reference.exec(legacySchemas[version]);
    const guards = database.prepare("SELECT name FROM sqlite_master WHERE name GLOB 'polylinedb_retired_*'").all();
    if (guards.length && historicalRetirement(database) === undefined) throw new PolylinedbError('invalid_store', 'Historical retirement guards differ from the canonical guards', 409);
    const sql = "SELECT type,name,tbl_name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' AND name NOT GLOB 'polylinedb_retired_*' ORDER BY name";
    if (JSON.stringify(database.prepare(sql).all()) !== JSON.stringify(reference.prepare(sql).all())) throw new PolylinedbError('invalid_store', 'Historical export requires a canonical schema', 409);
    const all = (sql: string) => database.prepare(sql).all();
    const issues = { format: 'polylinedb.snapshot', version: 2,
      issues: all('SELECT * FROM issues').map(row => {
        const issue = issueRow(row); const split = issue.id.lastIndexOf('.');
        if (row.sort_key !== issueSortKey(issue.id) || row.parent_id !== (split < 0 ? null : issue.id.slice(0, split))) throw new PolylinedbError('invalid_store', 'Historical issue identity differs', 500);
        return issue;
      }), comments: all('SELECT * FROM comments').map(commentRow), counters: all('SELECT * FROM counters'), requests: all('SELECT * FROM requests') };
    const memories = () => ({ memories: all('SELECT * FROM memories').map(row => {
      const memory = memoryRow(row);
      if (row.sort_key !== memorySortKey(memory.id)) throw new PolylinedbError('invalid_store', 'Historical memory ordering differs', 500);
      return memory;
    }), memory_counters: all('SELECT * FROM memory_counters'), memory_requests: all('SELECT * FROM memory_requests') });
    const claims = () => ({ issue_claims: all('SELECT * FROM issue_claims').map(claimRow), claim_requests: all('SELECT * FROM claim_requests').map(claimRequestRow) });
    const dependencies = () => ({ dependencies: all('SELECT * FROM dependencies'), dependency_revisions: all('SELECT * FROM dependency_revisions'), dependency_requests: all('SELECT * FROM dependency_requests') });
    const landOrderAndResources = () => ({ land_order: all('SELECT later_id,earlier_id FROM land_order'),
      land_order_revisions: all('SELECT later_id,revision FROM land_order_revisions'), land_order_requests: all('SELECT * FROM land_order_requests'),
      issue_resources: all('SELECT * FROM issue_resources'), resource_revisions: all('SELECT issue_id,revision FROM resource_revisions'), resource_requests: all('SELECT * FROM resource_requests') });
    const complete = version === 2 ? convertSnapshotV2(issues)
      : version === 3 || version === 4 ? convertSnapshotV3({ ...issues, version: 3, ...memories() })
      : version === 5 ? convertSnapshotV4({ ...issues, version: 4, ...memories(), ...dependencies() })
      : version === 6 || version === 7 ? convertSnapshotV5({ ...issues, version: 5, ...memories(), ...dependencies(), ...claims() })
      : version === 8 ? convertSnapshotV6({ ...issues, version: 6, ...memories(), ...dependencies(), ...claims() })
      : version === 9 ? convertSnapshotV7({ ...issues, version: 7, ...memories(), ...dependencies(), ...claims(), ...landOrderAndResources() })
      // Schema 10 comments carry their edit fields, which commentRow keeps and snapshot 8 expects.
      : version === 10 ? convertSnapshotV8({ ...issues, version: 8, ...memories(), ...dependencies(), ...claims(), ...landOrderAndResources() })
      : version === 11 ? convertSnapshotV9({ ...issues, version: 9, comments: all('SELECT * FROM comments').map(storedCommentRow), ...memories(), ...dependencies(), ...claims(), ...landOrderAndResources(),
        stars: all('SELECT * FROM stars').map(starRow) })
      // A schema 12 store holds snapshot 10: schema 13 changed the change feed, which no snapshot carries, and added discovery links, which convert as none.
      : version === 12 ? convertSnapshotV10({ ...issues, version: 10, comments: all('SELECT * FROM comments').map(storedCommentRow), ...memories(), ...dependencies(), ...claims(), ...landOrderAndResources(),
        stars: all('SELECT * FROM stars').map(starRow), issue_items: all('SELECT * FROM issue_items').map(row => ({ ...itemRow(row), request_id: String(row.request_id) })) })
      // A schema 13 or 14 store holds snapshot 11: schema 14 only added indexes, and snapshot 11 predates the moved names.
      : version === 13 || version === 14 ? convertSnapshotV11({ ...issues, version: 11, comments: all('SELECT * FROM comments').map(storedCommentRow), ...memories(), ...dependencies(), ...claims(), ...landOrderAndResources(),
        stars: all('SELECT * FROM stars').map(starRow), issue_items: all('SELECT * FROM issue_items').map(row => ({ ...itemRow(row), request_id: String(row.request_id) })),
        issue_discoveries: all('SELECT * FROM issue_discoveries').map(discoveryRow) })
      // A schema 15 store holds snapshot 12: schema 16 added roles, which convert as none.
      : version === 15 ? convertSnapshotV12({ ...issues, version: 12, comments: all('SELECT * FROM comments').map(storedCommentRow), ...memories(), ...dependencies(), ...claims(), ...landOrderAndResources(),
        stars: all('SELECT * FROM stars').map(starRow), issue_items: all('SELECT * FROM issue_items').map(row => ({ ...itemRow(row), request_id: String(row.request_id) })),
        issue_discoveries: all('SELECT * FROM issue_discoveries').map(discoveryRow),
        project_moves: all('SELECT * FROM project_moves').map(projectMoveRow), issue_keys: all('SELECT * FROM issue_keys').map(issueKeyRow) })
      // A schema 16 store holds snapshot 13: schema 17 added team coordination records, which convert as none.
      : convertSnapshotV13({ ...issues, version: 13, comments: all('SELECT * FROM comments').map(storedCommentRow), ...memories(), ...dependencies(), ...claims(), ...landOrderAndResources(),
        stars: all('SELECT * FROM stars').map(starRow), issue_items: all('SELECT * FROM issue_items').map(row => ({ ...itemRow(row), request_id: String(row.request_id) })),
        issue_discoveries: all('SELECT * FROM issue_discoveries').map(discoveryRow),
        project_moves: all('SELECT * FROM project_moves').map(projectMoveRow), issue_keys: all('SELECT * FROM issue_keys').map(issueKeyRow),
        roles: all('SELECT * FROM roles').map(roleRow), role_requests: all('SELECT * FROM role_requests').map(roleRequestRow),
        role_holds: all('SELECT * FROM role_holds').map(row => ({ ...holdRow(row), payload: String(row.payload) })) });
    database.exec('COMMIT'); return complete;
  } finally { reference.close(); database.close(); }
}
