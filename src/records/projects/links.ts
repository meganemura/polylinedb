// Owns the operation boundary for renamed names: what a caller names goes to the current project and the issue's id,
// and every issue a result names comes back as its current key. The domains below see ids and current project names only.
// See docs/adr/0027-moved-projects-and-keys.md.
import { PolylinedbError } from '../store/errors.ts';
import { issueQueries } from '../store/issue-queries.ts';
import type { SqlExecutor } from '../store/sql.ts';

const issuePattern = /^[a-z][a-z0-9]{0,15}-[1-9][0-9]*(\.[1-9][0-9]*){0,7}$/;
// The fields that hold issue references, in operations and in results. Text fields such as body never appear here,
// so a key written in prose stays as it was written.
const issueFields = new Set(['id', 'issue_id', 'parent', 'parent_id', 'dependent_id', 'blocker_id', 'later_id', 'earlier_id',
  'discovered_from', 'discovered', 'after', 'before', 'next_cursor', 'open_blockers', 'dependent', 'dependents_next', 'issue', 'issue_ids', 'ids']);
// A cursor is an issue's place in key order, so it stays a key: an old key moves to the current key, never to the id.
const cursorFields = new Set(['after']);

export type ProjectMoved = { from: string; to: string };
export type KeyMoved = { from: string; to: string };
export type Notes = { project_moved?: ProjectMoved; key_moved?: KeyMoved[] };

type Visit = (value: string, field: string) => string;
function walk(value: unknown, visit: Visit, field = '', inIssueField = false): unknown {
  if (typeof value === 'string') return inIssueField && issuePattern.test(value) ? visit(value, field) : value;
  if (Array.isArray(value)) return value.map(entry => walk(entry, visit, field, inIssueField));
  if (value === null || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype) return value;
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, walk(entry, visit, key, issueFields.has(key))]));
}
function collect(value: unknown, skip: (field: string) => boolean): string[] {
  const found = new Set<string>();
  walk(value, (text, field) => { if (!skip(field)) found.add(text); return text; });
  return [...found];
}

async function followProject(db: SqlExecutor, project: string): Promise<string | undefined> {
  const [row] = await db.reads.all(issueQueries.projectMove, { project });
  return typeof row?.moved_to === 'string' ? row.moved_to : undefined;
}

/** Sends a moved project name to its current name and each issue key to its issue's id, and notes what moved. */
export async function routeOperation<T extends { op: string }>(db: SqlExecutor, operation: T): Promise<{ operation: T; notes: Notes }> {
  const notes: Notes = {};
  let routed: Record<string, unknown> = { ...operation };
  const named = typeof routed.project === 'string' ? routed.project : operation.op === 'project_rename' && typeof routed.from === 'string' ? routed.from : undefined;
  if (named !== undefined) {
    const to = await followProject(db, named);
    if (to !== undefined) {
      notes.project_moved = { from: named, to };
      routed = operation.op === 'project_rename' ? { ...routed, from: to } : { ...routed, project: to };
    }
  }
  if (operation.op === 'update' && Array.isArray(routed.changes)) {
    routed.changes = await Promise.all(routed.changes.map(async (change: unknown) => {
      if (!change || typeof change !== 'object') return change;
      const entry = change as Record<string, unknown>;
      if (entry.field !== 'project' || typeof entry.value !== 'string') return change;
      const to = await followProject(db, entry.value);
      if (to === undefined) return change;
      notes.project_moved = { from: entry.value, to };
      return { ...entry, value: to };
    }));
  }
  // A memory ID looks like no issue key, and a memory operation names no issue.
  if (operation.op.startsWith('memory_')) return { operation: routed as T, notes };
  const keys = collect(routed, () => false);
  if (keys.length === 0) return { operation: routed as T, notes };
  const rows = await db.reads.all(issueQueries.keysNamed, { keys });
  const byKey = new Map(rows.map(row => [String(row.key), { id: String(row.issue_id), current: row.current === 1, currentKey: String(row.current_key) }]));
  const moved = new Map<string, string>();
  routed = walk(routed, (key, field) => {
    const found = byKey.get(key);
    if (!found) return key;
    if (!found.current) moved.set(key, found.currentKey);
    return cursorFields.has(field) ? found.currentKey : found.id;
  }) as Record<string, unknown>;
  // A child's id extends its parent's id, so a child of a renamed parent takes the prefix of the parent's id.
  if (operation.op === 'create' && typeof routed.parent === 'string') routed.prefix = routed.parent.slice(0, routed.parent.indexOf('-'));
  if (moved.size) notes.key_moved = [...moved].map(([from, to]) => ({ from, to }));
  return { operation: routed as T, notes };
}

/** Writes every issue a value names as its current key. */
export async function presentKeys<T>(db: SqlExecutor, value: T): Promise<T> {
  const ids = collect(value, () => false);
  if (ids.length === 0) return value;
  const rows = await db.reads.all(issueQueries.currentKeys, { ids });
  if (rows.length === 0) return value;
  const keys = new Map(rows.map(row => [String(row.issue_id), String(row.key)]));
  // A child of a renamed parent that was filed before the rename carries its own key row, so one lookup per id is enough.
  return walk(value, id => keys.get(id) ?? id) as T;
}

/** Writes an error's details with current keys, so a refusal names what the caller can use. */
export async function presentError(db: SqlExecutor, error: unknown): Promise<unknown> {
  if (!(error instanceof PolylinedbError) || error.details === undefined) return error;
  try {
    const details = await presentKeys(db, error.details);
    return details === error.details ? error : new PolylinedbError(error.code, error.message, error.status, details);
  } catch { return error; }
}
