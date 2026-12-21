// Owns additive D1 merge planning and local source retirement. Remote selection and execution stay outside.
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { issueRow, storedCommentRow } from '../src/records/persistence/persistence.ts';
import { issueSortKey } from '../src/records/persistence/persistence.ts';
import { fields, SCHEMA_SQL, SCHEMA_VERSION } from '../src/records/persistence/persistence.ts';
import { discoveryRow, itemRow, memoryRow, memorySortKey, storedItemColumns } from '../src/records/persistence/persistence.ts';
import { issueKeyRow, projectMoveRow } from '../src/records/persistence/persistence.ts';
import { holdRow, roleRequestRow, roleRow, storedHoldColumns } from '../src/records/persistence/persistence.ts';
import { teamKnowledgeRow, teamKnowledgeSortKey, teamNotificationRow, teamOpReceiptRow, teamReadCursorRow, teamRequestRow, teamRequestSortKey, teamWorkStateRow } from '../src/records/persistence/persistence.ts';
import { canonicalSnapshot, parseSnapshot } from '../src/records/persistence/persistence.ts';
import type { Snapshot } from '../src/records/persistence/persistence.ts';

export const tables = ['issues', 'comments', 'counters', 'requests', 'memories', 'memory_counters', 'memory_requests', 'dependencies', 'dependency_revisions', 'dependency_requests', 'issue_claims', 'claim_requests', 'land_order', 'land_order_revisions', 'land_order_requests', 'issue_resources', 'resource_revisions', 'resource_requests', 'stars', 'issue_items', 'issue_discoveries', 'project_moves', 'issue_keys', 'roles', 'role_requests', 'role_holds', 'team_work_state', 'team_request_counters', 'team_requests', 'team_knowledge_counters', 'team_knowledge', 'team_notifications', 'team_read_cursors', 'team_op_receipts', 'memory_store_identity', 'project_memory_revisions'] as const;
export type Table = typeof tables[number];
export type SqlValue = string | number | null;
export type Row = Record<string, SqlValue>;
export type Rows = Readonly<Record<Table, readonly Row[]>>;
export type Statement = { sql: string; params: SqlValue[] };
export type Counts = { added: Record<Table, number>; total: Record<Table, number> };
export type MergePlan = { statements: Statement[]; expectedSnapshot: Snapshot; digest: string; counts: Counts };

const primaryKey: Record<Table, string> = {
  issues: 'id', comments: 'id', counters: 'scope', requests: 'request_id', memories: 'id',
  memory_counters: 'prefix', memory_requests: 'request_id',
  dependencies: 'dependent_id', dependency_revisions: 'dependent_id', dependency_requests: 'request_id',
  issue_claims: 'issue_id', claim_requests: 'request_id', memory_store_identity: 'singleton', project_memory_revisions: 'project',
  land_order: 'later_id', land_order_revisions: 'later_id', land_order_requests: 'request_id',
  issue_resources: 'issue_id', resource_revisions: 'issue_id', resource_requests: 'request_id', stars: 'comment_id', issue_items: 'request_id', issue_discoveries: 'issue_id',
  project_moves: 'project', issue_keys: 'key',
  roles: 'project', role_requests: 'request_id', role_holds: 'hold_id',
  team_work_state: 'issue_id', team_request_counters: 'prefix', team_requests: 'id', team_knowledge_counters: 'prefix',
  team_knowledge: 'id', team_notifications: 'seq', team_read_cursors: 'project', team_op_receipts: 'request_id',
};
// An edge table has no single-column key, so its rows are keyed and ordered by both endpoints.
const edgeColumns: Partial<Record<Table, readonly [string, string]>> = { dependencies: ['dependent_id', 'blocker_id'], land_order: ['later_id', 'earlier_id'] };
// A star is keyed by its comment and its starrer, both text, so it is ordered by the pair as stored.
// A role is keyed by its project and its slug, both text, so it is ordered by the pair as stored.
const pairColumns: Partial<Record<Table, readonly [string, string]>> = { stars: ['comment_id', 'starrer'], roles: ['project', 'slug'], team_read_cursors: ['project', 'recipient_role'] };
// A resource entry is keyed by its issue and a number, so it is ordered by the issue, then the number.
const entryTable = 'issue_resources';
function entryKey(row: Row): [string, number] {
  const seq = row.seq;
  if (typeof seq !== 'number' || !Number.isSafeInteger(seq)) return fail('Resource entry seq must be an integer');
  return [textField(row, 'issue_id'), seq];
}
const maximumJsonBytes = 400_000;
const maximumSqlBytes = 100_000;
const maximumParameters = 100;

function fail(message: string): never { throw new Error(message); }

function columnsFor(database: DatabaseSync, table: Table): string[] {
  const columns = database.prepare(`PRAGMA table_info("${table}")`).all().map(row => row.name);
  if (columns.length === 0 || columns.some(column => typeof column !== 'string')) fail(`Canonical schema has no columns for ${table}`);
  return columns.map(column => {
    if (typeof column !== 'string' || !/^[a-z][a-z0-9_]*$/.test(column)) fail(`Invalid canonical column for ${table}`);
    return column;
  });
}

function canonicalColumns(): Record<Table, string[]> {
  const database = new DatabaseSync(':memory:');
  try {
    database.exec(SCHEMA_SQL);
    return {
      issues: columnsFor(database, 'issues'),
      comments: columnsFor(database, 'comments'),
      counters: columnsFor(database, 'counters'),
      requests: columnsFor(database, 'requests'),
      memories: columnsFor(database, 'memories'),
      memory_counters: columnsFor(database, 'memory_counters'),
      memory_requests: columnsFor(database, 'memory_requests'),
      dependencies: columnsFor(database, 'dependencies'), dependency_revisions: columnsFor(database, 'dependency_revisions'), dependency_requests: columnsFor(database, 'dependency_requests'),
      issue_claims: columnsFor(database, 'issue_claims'), claim_requests: columnsFor(database, 'claim_requests'),
      land_order: columnsFor(database, 'land_order'), land_order_revisions: columnsFor(database, 'land_order_revisions'), land_order_requests: columnsFor(database, 'land_order_requests'),
      issue_resources: columnsFor(database, 'issue_resources'), resource_revisions: columnsFor(database, 'resource_revisions'), resource_requests: columnsFor(database, 'resource_requests'),
      stars: columnsFor(database, 'stars'), issue_items: columnsFor(database, 'issue_items'), issue_discoveries: columnsFor(database, 'issue_discoveries'),
      project_moves: columnsFor(database, 'project_moves'), issue_keys: columnsFor(database, 'issue_keys'),
      roles: columnsFor(database, 'roles'), role_requests: columnsFor(database, 'role_requests'), role_holds: columnsFor(database, 'role_holds'),
      team_work_state: columnsFor(database, 'team_work_state'), team_request_counters: columnsFor(database, 'team_request_counters'), team_requests: columnsFor(database, 'team_requests'),
      team_knowledge_counters: columnsFor(database, 'team_knowledge_counters'), team_knowledge: columnsFor(database, 'team_knowledge'), team_notifications: columnsFor(database, 'team_notifications'),
      team_read_cursors: columnsFor(database, 'team_read_cursors'), team_op_receipts: columnsFor(database, 'team_op_receipts'),
      memory_store_identity: columnsFor(database, 'memory_store_identity'), project_memory_revisions: columnsFor(database, 'project_memory_revisions'),
    };
  } finally { database.close(); }
}

const columns = canonicalColumns();

function plainRecord(value: unknown, description: string): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) fail(`${description} must be an object`);
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) fail(`${description} must be a plain object`);
  const record: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(value)) record[key] = field;
  return record;
}

function sqlValue(value: unknown, description: string): SqlValue {
  if (value === null || typeof value === 'string') return value;
  if (typeof value === 'number' && Number.isSafeInteger(value)) return value;
  return fail(`${description} must contain only text, safe integers, or null`);
}

function parseRow(value: unknown, table: Table): Row {
  const input = plainRecord(value, `${table} row`);
  const actualColumns = Object.keys(input).sort();
  const expectedColumns = [...columns[table]].sort();
  if (actualColumns.join('\0') !== expectedColumns.join('\0')) fail(`${table} row columns differ from the canonical schema`);
  const row: Row = {};
  for (const column of columns[table]) row[column] = sqlValue(input[column], `${table}.${column}`);
  return row;
}

function parseCollection(value: unknown, table: Table): Row[] {
  if (!Array.isArray(value)) fail(`${table} must be an array`);
  return value.map(row => parseRow(row, table));
}

function parseRows(value: unknown): Rows {
  const input = plainRecord(value, 'Raw rows');
  if (Object.keys(input).sort().join('\0') !== [...tables].sort().join('\0')) fail('Raw rows must contain all canonical collections');
  return {
    issues: parseCollection(input.issues, 'issues'),
    comments: parseCollection(input.comments, 'comments'),
    counters: parseCollection(input.counters, 'counters'),
    requests: parseCollection(input.requests, 'requests'),
    memories: parseCollection(input.memories, 'memories'),
    memory_counters: parseCollection(input.memory_counters, 'memory_counters'),
    memory_requests: parseCollection(input.memory_requests, 'memory_requests'),
    dependencies: parseCollection(input.dependencies, 'dependencies'), dependency_revisions: parseCollection(input.dependency_revisions, 'dependency_revisions'), dependency_requests: parseCollection(input.dependency_requests, 'dependency_requests'),
    issue_claims: parseCollection(input.issue_claims, 'issue_claims'), claim_requests: parseCollection(input.claim_requests, 'claim_requests'),
    land_order: parseCollection(input.land_order, 'land_order'), land_order_revisions: parseCollection(input.land_order_revisions, 'land_order_revisions'), land_order_requests: parseCollection(input.land_order_requests, 'land_order_requests'),
    issue_resources: parseCollection(input.issue_resources, 'issue_resources'), resource_revisions: parseCollection(input.resource_revisions, 'resource_revisions'), resource_requests: parseCollection(input.resource_requests, 'resource_requests'),
    stars: parseCollection(input.stars, 'stars'), issue_items: parseCollection(input.issue_items, 'issue_items'), issue_discoveries: parseCollection(input.issue_discoveries, 'issue_discoveries'),
    project_moves: parseCollection(input.project_moves, 'project_moves'), issue_keys: parseCollection(input.issue_keys, 'issue_keys'),
    roles: parseCollection(input.roles, 'roles'), role_requests: parseCollection(input.role_requests, 'role_requests'), role_holds: parseCollection(input.role_holds, 'role_holds'),
    team_work_state: parseCollection(input.team_work_state, 'team_work_state'), team_request_counters: parseCollection(input.team_request_counters, 'team_request_counters'), team_requests: parseCollection(input.team_requests, 'team_requests'),
    team_knowledge_counters: parseCollection(input.team_knowledge_counters, 'team_knowledge_counters'), team_knowledge: parseCollection(input.team_knowledge, 'team_knowledge'), team_notifications: parseCollection(input.team_notifications, 'team_notifications'),
    team_read_cursors: parseCollection(input.team_read_cursors, 'team_read_cursors'), team_op_receipts: parseCollection(input.team_op_receipts, 'team_op_receipts'),
    memory_store_identity: parseCollection(input.memory_store_identity, 'memory_store_identity'), project_memory_revisions: parseCollection(input.project_memory_revisions, 'project_memory_revisions'),
  };
}

function valueForIssueField(issue: Snapshot['issues'][number], field: typeof fields[number]): SqlValue {
  switch (field) {
    case 'tool': return issue.tool;
    case 'project': return issue.project;
    case 'body': return issue.body;
    case 'status': return issue.status;
    case 'type': return issue.type;
    case 'priority': return issue.priority;
    case 'labels': return JSON.stringify(issue.labels);
    default: { const unreachable: never = field; return unreachable; }
  }
}

// A renamed issue sorts by its current key, as the operation that renamed it wrote.
function issueRowFromSnapshot(issue: Snapshot['issues'][number], currentKeys: ReadonlyMap<string, string>): Row {
  const parentSeparator = issue.id.lastIndexOf('.');
  const row: Row = {
    id: issue.id,
    parent_id: parentSeparator < 0 ? null : issue.id.slice(0, parentSeparator),
    sort_key: issueSortKey(currentKeys.get(issue.id) ?? issue.id),
  };
  for (const field of fields) {
    row[field === 'labels' ? 'labels_json' : field] = valueForIssueField(issue, field);
    row[`${field}_v`] = issue.versions[field];
  }
  row.created_at = issue.created_at;
  row.created_by = issue.created_by;
  row.updated_at = issue.updated_at;
  row.updated_by = issue.updated_by;
  row.closed_at = issue.closed_at;
  row.closed_by = issue.closed_by;
  return row;
}

function rowsFromSnapshot(snapshot: Snapshot, metadata: Pick<Rows, 'memory_store_identity' | 'project_memory_revisions'>): Rows {
  const currentKeys = new Map(snapshot.issue_keys.filter(row => row.current).map(row => [row.issue_id, row.key]));
  return {
    issues: snapshot.issues.map(issue => issueRowFromSnapshot(issue, currentKeys)),
    comments: snapshot.comments.map(row => ({ ...row })),
    counters: snapshot.counters.map(row => ({ ...row })),
    requests: snapshot.requests.map(row => ({ ...row })),
    memories: snapshot.memories.map(memory => ({ ...memory, sort_key: memorySortKey(memory.id) })),
    memory_counters: snapshot.memory_counters.map(row => ({ ...row })),
    memory_requests: snapshot.memory_requests.map(row => ({ ...row })),
    dependencies: snapshot.dependencies.map(row => ({ ...row })), dependency_revisions: snapshot.dependency_revisions.map(row => ({ ...row })), dependency_requests: snapshot.dependency_requests.map(row => ({ ...row })),
    issue_claims: snapshot.issue_claims.map(row => ({ ...row })), claim_requests: snapshot.claim_requests.map(row => ({ ...row })),
    land_order: snapshot.land_order.map(row => ({ ...row })), land_order_revisions: snapshot.land_order_revisions.map(row => ({ ...row })), land_order_requests: snapshot.land_order_requests.map(row => ({ ...row })),
    issue_resources: snapshot.issue_resources.map(row => ({ ...row })), resource_revisions: snapshot.resource_revisions.map(row => ({ ...row })), resource_requests: snapshot.resource_requests.map(row => ({ ...row })),
    stars: snapshot.stars.map(row => ({ ...row })), issue_items: snapshot.issue_items.map(storedItemColumns),
    issue_discoveries: snapshot.issue_discoveries.map(row => ({ ...row })),
    project_moves: snapshot.project_moves.map(row => ({ ...row })), issue_keys: snapshot.issue_keys.map(row => ({ ...row, current: row.current ? 1 : 0 })),
    roles: snapshot.roles.map(row => ({ ...row })), role_requests: snapshot.role_requests.map(row => ({ ...row })), role_holds: snapshot.role_holds.map(storedHoldColumns),
    team_work_state: snapshot.team_work_state.map(row => ({ ...row })),
    team_request_counters: snapshot.team_request_counters.map(row => ({ ...row })),
    team_requests: snapshot.team_requests.map(row => ({ ...row, sort_key: teamRequestSortKey(row.id) })),
    team_knowledge_counters: snapshot.team_knowledge_counters.map(row => ({ ...row })),
    team_knowledge: snapshot.team_knowledge.map(row => ({ ...row, sort_key: teamKnowledgeSortKey(row.id) })),
    team_notifications: snapshot.team_notifications.map(row => ({ ...row })),
    team_read_cursors: snapshot.team_read_cursors.map(row => ({ ...row })),
    team_op_receipts: snapshot.team_op_receipts.map(row => ({ ...row })),
    ...metadata,
  };
}

function rowKey(row: Row, table: Table): string {
  if (table === 'memory_store_identity') { if (row.singleton !== 1) return fail('Invalid store identity singleton'); return '1'; }
  if (table === entryTable) return JSON.stringify(entryKey(row));
  const edge = edgeColumns[table] ?? pairColumns[table];
  if (edge) return JSON.stringify([textField(row, edge[0]), textField(row, edge[1])]);
  if (table === 'team_notifications') {
    const seq = row.seq;
    if (typeof seq !== 'number' || !Number.isSafeInteger(seq)) fail('team_notifications seq must be an integer');
    return String(seq);
  }
  const value = row[primaryKey[table]];
  if (typeof value !== 'string') fail(`${table} primary key must be text`);
  return value;
}

function textField(row: Row, field: string): string {
  const value = row[field];
  if (typeof value !== 'string') fail(`Receipt field ${field} must be text`);
  return value;
}

function rowSignature(row: Row, table: Table): string {
  return JSON.stringify(columns[table].map(column => row[column]));
}

function assertCanonicalRows(actual: Rows, expected: Rows): void {
  for (const table of tables) {
    const expectedRows = new Map(expected[table].map(row => [rowKey(row, table), rowSignature(row, table)]));
    if (actual[table].length !== expectedRows.size) fail(`${table} rows are not a canonical snapshot`);
    for (const row of actual[table]) {
      if (expectedRows.get(rowKey(row, table)) !== rowSignature(row, table)) fail(`${table} rows are not a canonical snapshot`);
    }
  }
}

function snapshotFromRows(rows: Rows): Snapshot {
  if (rows.memory_store_identity.length !== 1 || rows.memory_store_identity[0]?.singleton !== 1 || typeof rows.memory_store_identity[0]?.incarnation !== 'string' || !/^[a-f0-9]{32}$/.test(rows.memory_store_identity[0].incarnation)) fail('Invalid captured store incarnation');
  const projects = new Set<string>();
  for (const row of rows.project_memory_revisions) {
    if (typeof row.project !== 'string' || !row.project || typeof row.revision !== 'number' || !Number.isSafeInteger(row.revision) || row.revision < 0 || projects.has(row.project)) fail('Invalid captured project memory revision');
    projects.add(row.project);
  }
  for (const row of rows.memories) if (!projects.has(textField(row, 'project'))) fail('Memory project has no captured revision');
  const snapshot = parseSnapshot({
    format: 'polylinedb.snapshot',
    version: 14,
    issues: rows.issues.map(issueRow),
    comments: rows.comments.map(storedCommentRow),
    counters: rows.counters,
    requests: rows.requests,
    memories: rows.memories.map(memoryRow),
    memory_counters: rows.memory_counters,
    memory_requests: rows.memory_requests,
    dependencies: rows.dependencies, dependency_revisions: rows.dependency_revisions, dependency_requests: rows.dependency_requests,
    issue_claims: rows.issue_claims, claim_requests: rows.claim_requests,
    land_order: rows.land_order, land_order_revisions: rows.land_order_revisions, land_order_requests: rows.land_order_requests,
    issue_resources: rows.issue_resources, resource_revisions: rows.resource_revisions, resource_requests: rows.resource_requests,
    stars: rows.stars,
    issue_items: rows.issue_items.map(row => ({ ...itemRow(row), request_id: textField(row, 'request_id') })),
    issue_discoveries: rows.issue_discoveries.map(discoveryRow),
    project_moves: rows.project_moves.map(projectMoveRow), issue_keys: rows.issue_keys.map(issueKeyRow),
    roles: rows.roles.map(roleRow), role_requests: rows.role_requests.map(roleRequestRow),
    role_holds: rows.role_holds.map(row => ({ ...holdRow(row), payload: textField(row, 'payload') })),
    team_work_state: rows.team_work_state.map(teamWorkStateRow),
    team_request_counters: rows.team_request_counters,
    team_requests: rows.team_requests.map(teamRequestRow),
    team_knowledge_counters: rows.team_knowledge_counters,
    team_knowledge: rows.team_knowledge.map(teamKnowledgeRow),
    team_notifications: rows.team_notifications.map(teamNotificationRow),
    team_read_cursors: rows.team_read_cursors.map(teamReadCursorRow),
    team_op_receipts: rows.team_op_receipts.map(teamOpReceiptRow),
  });
  assertCanonicalRows(rows, rowsFromSnapshot(snapshot, { memory_store_identity: rows.memory_store_identity, project_memory_revisions: rows.project_memory_revisions }));
  return snapshot;
}

export function rawToSnapshot(value: unknown): Snapshot {
  return snapshotFromRows(parseRows(value));
}

function disjointValues(left: readonly string[], right: readonly string[], message: string): void {
  const rightValues = new Set(right);
  if (left.some(value => rightValues.has(value))) fail(message);
}

function assertDisjoint(source: Rows, destination: Rows): void {
  disjointValues(source.memories.map(row => rowKey(row, 'memories')), destination.memory_requests.map(row => textField(row, 'memory_id')), 'A destination deletion receipt would be undone by a source memory');
  disjointValues(destination.memories.map(row => rowKey(row, 'memories')), source.memory_requests.map(row => textField(row, 'memory_id')), 'A source deletion receipt would be undone by a destination memory');
  disjointValues(source.requests.map(row => textField(row, 'issue_id')), destination.requests.map(row => textField(row, 'issue_id')), 'Source and destination receipts share an issue ID');
  disjointValues(source.memory_requests.map(row => textField(row, 'memory_id')), destination.memory_requests.map(row => textField(row, 'memory_id')), 'Source and destination receipts share a memory ID');
  for (const table of ['counters', 'memory_counters'] as const) {
    disjointValues(source[table].map(row => rowKey(row, table)), destination[table].map(row => rowKey(row, table)), 'Source and destination share a counter namespace');
  }
  for (const table of tables) {
    if (table === 'memory_store_identity' || table === 'project_memory_revisions' || table === 'team_notifications') continue;
    disjointValues(source[table].map(row => rowKey(row, table)), destination[table].map(row => rowKey(row, table)), `Source and destination share a ${table} key`);
  }
}

function compareBinaryText(left: string, right: string): number { return left < right ? -1 : left > right ? 1 : 0; }

// An issue's place is its stored sort key, which follows its current key once a rename moved it.
type SortKey = (id: string) => string;
function orderedRows(rows: readonly Row[], table: Table, sortKey: SortKey = issueSortKey): Row[] {
  if (table === entryTable) return [...rows].sort((left, right) => {
    const [leftIssue, leftSeq] = entryKey(left); const [rightIssue, rightSeq] = entryKey(right);
    return compareBinaryText(sortKey(leftIssue), sortKey(rightIssue)) || leftSeq - rightSeq;
  });
  const edge = edgeColumns[table];
  if (edge) return [...rows].sort((left, right) => compareBinaryText(sortKey(textField(left, edge[0])), sortKey(textField(right, edge[0]))) || compareBinaryText(sortKey(textField(left, edge[1])), sortKey(textField(right, edge[1]))));
  const pair = pairColumns[table];
  if (pair) return [...rows].sort((left, right) => compareBinaryText(textField(left, pair[0]), textField(right, pair[0])) || compareBinaryText(textField(left, pair[1]), textField(right, pair[1])));
  return [...rows].sort((left, right) => compareBinaryText(rowKey(left, table), rowKey(right, table)));
}

function issueInsertOrder(rows: readonly Row[]): Row[] {
  return [...rows].sort((left, right) => {
    const leftId = rowKey(left, 'issues');
    const rightId = rowKey(right, 'issues');
    return leftId.split('.').length - rightId.split('.').length || compareBinaryText(leftId, rightId);
  });
}

function serializedChunks(rows: readonly Row[]): { rows: Row[]; json: string }[] {
  const chunks: { rows: Row[]; json: string }[] = [];
  let current: Row[] = [];
  for (const row of rows) {
    const candidate = [...current, row];
    const json = JSON.stringify(candidate);
    if (Buffer.byteLength(json, 'utf8') <= maximumJsonBytes) {
      current = candidate;
      continue;
    }
    if (current.length === 0) fail('One raw row exceeds the D1 JSON transfer limit');
    chunks.push({ rows: current, json: JSON.stringify(current) });
    current = [row];
    if (Buffer.byteLength(JSON.stringify(current), 'utf8') > maximumJsonBytes) fail('One raw row exceeds the D1 JSON transfer limit');
  }
  if (current.length > 0) chunks.push({ rows: current, json: JSON.stringify(current) });
  return chunks;
}

function quoteIdentifier(value: string): string {
  if (!/^[a-z][a-z0-9_]*$/.test(value)) fail('Invalid canonical SQL identifier');
  return `"${value}"`;
}

function checkedStatement(statement: Statement): Statement {
  if (Buffer.byteLength(statement.sql, 'utf8') >= maximumSqlBytes || statement.params.length > maximumParameters) fail('D1 statement limit exceeded');
  return statement;
}

function schemaGuard(): Statement {
  return checkedStatement({
    sql: `INSERT INTO schema_version(version) SELECT 0 WHERE (SELECT COUNT(*) FROM schema_version) <> 1 OR NOT EXISTS (SELECT 1 FROM schema_version WHERE version = ${SCHEMA_VERSION})`,
    params: [],
  });
}

function destinationGuard(table: Table, chunk: { rows: Row[]; json: string }, lower: string | undefined, upper: string | undefined, sortKey: SortKey): Statement {
  const fieldList = columns[table].map(quoteIdentifier).join(', ');
  const jsonFields = columns[table].map(column => `json_extract(entry.value, '$.${column}') AS ${quoteIdentifier(column)}`).join(', ');
  const edge = edgeColumns[table];
  const pair = pairColumns[table];
  const entry = table === entryTable;
  const key = edge ? `((SELECT sort_key FROM issues WHERE id = ${edge[0]}),(SELECT sort_key FROM issues WHERE id = ${edge[1]}))`
    : pair ? `(${quoteIdentifier(pair[0])},${quoteIdentifier(pair[1])})`
    : entry ? '((SELECT sort_key FROM issues WHERE id = issue_id),seq)' : quoteIdentifier(primaryKey[table]);
  const placeholder = edge || pair || entry ? '(?,?)' : '?';
  const conditions = [lower === undefined ? '' : ` AND ${key} > ${placeholder}`, upper === undefined ? '' : ` AND ${key} <= ${placeholder}`].join('');
  const predicates = [lower, upper].filter((value): value is string => value !== undefined).flatMap((value): SqlValue[] => {
    if (entry) {
      const tuple: unknown = JSON.parse(value);
      if (!Array.isArray(tuple) || tuple.length !== 2 || typeof tuple[0] !== 'string' || typeof tuple[1] !== 'number') return fail('Invalid captured resource entry key');
      return [sortKey(tuple[0]), tuple[1]];
    }
    if (pair) {
      const tuple: unknown = JSON.parse(value);
      if (!Array.isArray(tuple) || tuple.length !== 2 || typeof tuple[0] !== 'string' || typeof tuple[1] !== 'string') return fail('Invalid captured star key');
      return [tuple[0], tuple[1]];
    }
    if (!edge) return [value];
    const tuple: unknown = JSON.parse(value);
    if (!Array.isArray(tuple) || tuple.length !== 2 || typeof tuple[0] !== 'string' || typeof tuple[1] !== 'string') return fail('Invalid captured edge tuple');
    return [sortKey(tuple[0]), sortKey(tuple[1])];
  });
  return checkedStatement({
    sql: `WITH captured AS (SELECT ${jsonFields} FROM json_each(?) AS entry), current_rows AS (SELECT ${fieldList} FROM ${quoteIdentifier(table)} WHERE 1${conditions}) INSERT INTO schema_version(version) SELECT 0 WHERE EXISTS (SELECT ${fieldList} FROM current_rows EXCEPT SELECT ${fieldList} FROM captured) OR EXISTS (SELECT ${fieldList} FROM captured EXCEPT SELECT ${fieldList} FROM current_rows)`,
    params: [chunk.json, ...predicates],
  });
}

function destinationGuards(rows: Rows): Statement[] {
  const statements: Statement[] = [];
  const sortKeys = new Map(rows.issues.map(row => [textField(row, 'id'), textField(row, 'sort_key')]));
  const sortKey = (id: string) => sortKeys.get(id) ?? issueSortKey(id);
  for (const table of tables) {
    const chunks = serializedChunks(orderedRows(rows[table], table, sortKey));
    if (chunks.length === 0) {
      statements.push(destinationGuard(table, { rows: [], json: '[]' }, undefined, undefined, sortKey));
      continue;
    }
    let lower: string | undefined;
    for (let index = 0; index < chunks.length; index += 1) {
      const chunk = chunks[index];
      if (!chunk) fail('Missing destination guard chunk');
      const lastRow = chunk.rows.at(-1);
      if (!lastRow) fail('Destination guard chunk must contain a row');
      const upper = index === chunks.length - 1 ? undefined : rowKey(lastRow, table);
      statements.push(destinationGuard(table, chunk, lower, upper, sortKey));
      lower = rowKey(lastRow, table);
    }
  }
  return statements;
}

function sourceInsert(table: Table, chunk: { rows: Row[]; json: string }): Statement {
  const fieldList = columns[table].map(quoteIdentifier).join(', ');
  const jsonFields = columns[table].map(column => `json_extract(entry.value, '$.${column}')`).join(', ');
  return checkedStatement({
    sql: `INSERT INTO ${quoteIdentifier(table)}(${fieldList}) SELECT ${jsonFields} FROM json_each(?) AS entry${table === 'dependency_revisions' ? ' WHERE 1 ON CONFLICT(dependent_id) DO UPDATE SET revision = excluded.revision WHERE dependency_revisions.revision = 1' : ''}`,
    params: [chunk.json],
  });
}

// The snapshot puts a reply after its target, and the reply trigger needs the target first, so comments go in that order.
function commentInsertOrder(rows: readonly Row[], snapshot: Snapshot): Row[] {
  const position = new Map(snapshot.comments.map((comment, index) => [comment.id, index]));
  return [...rows].sort((left, right) => (position.get(rowKey(left, 'comments')) ?? 0) - (position.get(rowKey(right, 'comments')) ?? 0));
}

function sourceInserts(rows: Rows, snapshot: Snapshot): Statement[] {
  const statements: Statement[] = [];
  for (const table of tables) {
    if (table === 'memory_store_identity' || table === 'project_memory_revisions') continue;
    const ordered = table === 'issues' ? issueInsertOrder(rows.issues) : table === 'comments' ? commentInsertOrder(rows.comments, snapshot) : orderedRows(rows[table], table);
    for (const chunk of serializedChunks(ordered)) statements.push(sourceInsert(table, chunk));
  }
  return statements;
}

function counts(rows: Rows): Record<Table, number> {
  return {
    issues: rows.issues.length,
    comments: rows.comments.length,
    counters: rows.counters.length,
    requests: rows.requests.length,
    memories: rows.memories.length,
    memory_counters: rows.memory_counters.length,
    memory_requests: rows.memory_requests.length,
    dependencies: rows.dependencies.length, dependency_revisions: rows.dependency_revisions.length, dependency_requests: rows.dependency_requests.length,
    issue_claims: rows.issue_claims.length, claim_requests: rows.claim_requests.length,
    land_order: rows.land_order.length, land_order_revisions: rows.land_order_revisions.length, land_order_requests: rows.land_order_requests.length,
    issue_resources: rows.issue_resources.length, resource_revisions: rows.resource_revisions.length, resource_requests: rows.resource_requests.length,
    stars: rows.stars.length, issue_items: rows.issue_items.length, issue_discoveries: rows.issue_discoveries.length,
    project_moves: rows.project_moves.length, issue_keys: rows.issue_keys.length,
    roles: rows.roles.length, role_requests: rows.role_requests.length, role_holds: rows.role_holds.length,
    team_work_state: rows.team_work_state.length, team_request_counters: rows.team_request_counters.length, team_requests: rows.team_requests.length,
    team_knowledge_counters: rows.team_knowledge_counters.length, team_knowledge: rows.team_knowledge.length, team_notifications: rows.team_notifications.length,
    team_read_cursors: rows.team_read_cursors.length, team_op_receipts: rows.team_op_receipts.length,
    memory_store_identity: rows.memory_store_identity.length, project_memory_revisions: rows.project_memory_revisions.length,
  };
}

export function additiveMerge(input: { source: unknown; destination: unknown }): MergePlan {
  const source = parseRows(input.source);
  const destination = parseRows(input.destination);
  const sourceSnapshot = snapshotFromRows(source);
  snapshotFromRows(destination);
  if (source.memory_store_identity[0]?.incarnation === destination.memory_store_identity[0]?.incarnation) fail('Source and destination store incarnations must differ');
  assertDisjoint(source, destination);
  const memoryRevisions = new Map(destination.project_memory_revisions.map(row => [textField(row, 'project'), Number(row.revision)]));
  for (const memory of source.memories) {
    const project = textField(memory, 'project'); const revision = (memoryRevisions.get(project) ?? 0) + 1;
    if (!Number.isSafeInteger(revision)) fail('Destination memory revision cannot increase'); memoryRevisions.set(project, revision);
  }
  const notifOffset = Math.max(0, ...destination.team_notifications.map(row => Number(row.seq)));
  const shiftedSource: Rows = notifOffset === 0
    ? source
    : {
        ...source,
        team_notifications: source.team_notifications.map(row => ({ ...row, seq: Number(row.seq) + notifOffset })),
        team_read_cursors: source.team_read_cursors.map(row => ({ ...row, acked_seq: Number(row.acked_seq) > 0 ? Number(row.acked_seq) + notifOffset : 0 })),
      };
  const merged: Rows = {
    issues: [...source.issues, ...destination.issues],
    comments: [...source.comments, ...destination.comments],
    counters: [...source.counters, ...destination.counters],
    requests: [...source.requests, ...destination.requests],
    memories: [...source.memories, ...destination.memories],
    memory_counters: [...source.memory_counters, ...destination.memory_counters],
    memory_requests: [...source.memory_requests, ...destination.memory_requests],
    dependencies: [...source.dependencies, ...destination.dependencies], dependency_revisions: [...source.dependency_revisions, ...destination.dependency_revisions], dependency_requests: [...source.dependency_requests, ...destination.dependency_requests],
    issue_claims: [...source.issue_claims, ...destination.issue_claims], claim_requests: [...source.claim_requests, ...destination.claim_requests],
    land_order: [...source.land_order, ...destination.land_order], land_order_revisions: [...source.land_order_revisions, ...destination.land_order_revisions], land_order_requests: [...source.land_order_requests, ...destination.land_order_requests],
    issue_resources: [...source.issue_resources, ...destination.issue_resources], resource_revisions: [...source.resource_revisions, ...destination.resource_revisions], resource_requests: [...source.resource_requests, ...destination.resource_requests],
    stars: [...source.stars, ...destination.stars], issue_items: [...source.issue_items, ...destination.issue_items], issue_discoveries: [...source.issue_discoveries, ...destination.issue_discoveries],
    project_moves: [...source.project_moves, ...destination.project_moves], issue_keys: [...source.issue_keys, ...destination.issue_keys],
    roles: [...source.roles, ...destination.roles], role_requests: [...source.role_requests, ...destination.role_requests], role_holds: [...source.role_holds, ...destination.role_holds],
    team_work_state: [...source.team_work_state, ...destination.team_work_state],
    team_request_counters: [...source.team_request_counters, ...destination.team_request_counters],
    team_requests: [...source.team_requests, ...destination.team_requests],
    team_knowledge_counters: [...source.team_knowledge_counters, ...destination.team_knowledge_counters],
    team_knowledge: [...source.team_knowledge, ...destination.team_knowledge],
    team_notifications: [...destination.team_notifications, ...shiftedSource.team_notifications],
    team_read_cursors: [...shiftedSource.team_read_cursors, ...destination.team_read_cursors],
    team_op_receipts: [...source.team_op_receipts, ...destination.team_op_receipts],
    memory_store_identity: destination.memory_store_identity,
    project_memory_revisions: [...memoryRevisions].map(([project, revision]) => ({ project, revision })),
  };
  const expectedSnapshot = snapshotFromRows(merged);
  const canonical = canonicalSnapshot(expectedSnapshot);
  const statements = [schemaGuard(), ...destinationGuards(destination), ...sourceInserts(shiftedSource, sourceSnapshot)];
  return {
    statements,
    expectedSnapshot,
    digest: createHash('sha256').update(canonical).digest('hex'),
    counts: { added: { ...counts(source), memory_store_identity: 0, project_memory_revisions: merged.project_memory_revisions.length - destination.project_memory_revisions.length }, total: counts(merged) },
  };
}

type DmlOperation = 'INSERT' | 'UPDATE' | 'DELETE';

function retirementSql(table: Table | 'memory_store_identity' | 'project_memory_revisions', operation: DmlOperation, connectionName: string): string {
  const triggerName = quoteIdentifier(`polylinedb_retired_${table}_${operation.toLowerCase()}`);
  const message = `This local database is retired. Use cloud connection ${connectionName}.`.replaceAll("'", "''");
  return `CREATE TRIGGER ${triggerName} BEFORE ${operation} ON ${quoteIdentifier(table)} BEGIN SELECT RAISE(ABORT, '${message}'); END`;
}

export function retireSource(database: DatabaseSync, connectionName: string): void {
  if (typeof connectionName !== 'string' || !/^[a-z][a-z0-9_-]{0,63}$/.test(connectionName)) fail('Invalid cloud connection name');
  if (!database.isTransaction) fail('Source retirement requires a caller-owned transaction');
  for (const table of tables) for (const operation of ['INSERT', 'UPDATE', 'DELETE'] as const) {
    const sql = retirementSql(table, operation, connectionName);
    const triggerName = `polylinedb_retired_${table}_${operation.toLowerCase()}`;
    const existing = database.prepare("SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = ?").get(triggerName);
    if (existing) {
      if (existing.sql !== sql) fail('Existing source retirement trigger differs');
      continue;
    }
    database.exec(sql);
  }
}

/** Lets a source take writes again after its transfer is proven absent from the destination. The caller proves that. */
export function reopenSource(database: DatabaseSync): void {
  if (!database.isTransaction) fail('Reopening a source requires a caller-owned transaction');
  for (const table of tables) for (const operation of ['insert', 'update', 'delete']) database.exec(`DROP TRIGGER IF EXISTS ${quoteIdentifier(`polylinedb_retired_${table}_${operation}`)}`);
}
