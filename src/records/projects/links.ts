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

// A store at an earlier schema has no link tables, so it has nothing to follow. Tests write such stores before an upgrade,
// and a Worker that reaches D1 before its upgrade keeps answering as before.
async function linkRows(read: () => Promise<Record<string, unknown>[]>): Promise<Record<string, unknown>[]> {
  try { return await read(); } catch (error) {
    if (error instanceof Error && /no such table: (project_moves|issue_keys)/.test(error.message)) return [];
    throw error;
  }
}

async function projectRoute(db: SqlExecutor, project: string) {
  try {
    const [row] = await db.reads.all(issueQueries.projectMove, { project });
    return { to: typeof row?.moved_to === 'string' ? row.moved_to : undefined, legacy: false };
  } catch (error) {
    if (!(error instanceof Error) || !/no such table: project_moves\b/.test(error.message)) throw error;
    return { to: undefined, legacy: true };
  }
}

export async function followProject(db: SqlExecutor, project: string): Promise<string | undefined> {
  return (await projectRoute(db, project)).to;
}

/** Sends a moved project name to its current name, and notes the move. Only an operation that names a project reads. */
export async function routeProject<T extends { op: string }>(db: SqlExecutor, operation: T): Promise<{ operation: T; notes: Notes; beforeProjectMoves: boolean }> {
  const notes: Notes = {};
  let beforeProjectMoves = false;
  const resolve = async (project: string) => {
    const route = await projectRoute(db, project);
    beforeProjectMoves ||= route.legacy;
    return route.to;
  };
  let routed: Record<string, unknown> = { ...operation };
  const named = typeof routed.project === 'string' ? routed.project : operation.op === 'project_rename' && typeof routed.from === 'string' ? routed.from : undefined;
  if (named !== undefined) {
    const to = await resolve(named);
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
      const to = await resolve(entry.value);
      if (to === undefined) return change;
      notes.project_moved = { from: entry.value, to };
      return { ...entry, value: to };
    }));
  }
  return { operation: routed as T, notes, beforeProjectMoves };
}

/** Whether an operation can name an issue. A memory ID looks like no issue key, and these operations name no issue. */
export function namesIssues(operation: { op: string }): boolean {
  return !operation.op.startsWith('memory_') && operation.op !== 'actor' && operation.op !== 'projects' && operation.op !== 'project_rename';
}

/**
 * Sends each key a caller named to its issue's id, or undefined when every name is already an id.
 * The operation runs first with the names as given, and only a refused one comes here: a key that is not an id names
 * no issue row, so the domains refuse it, and an id never needs this read. A cursor stays a key, because it is a place
 * in key order: an old key moves to the current key.
 */
export async function routeKeys<T extends { op: string }>(db: SqlExecutor, operation: T): Promise<{ operation: T; moved: KeyMoved[] } | undefined> {
  if (!namesIssues(operation)) return undefined;
  const keys = collect(operation, () => false);
  if (keys.length === 0) return undefined;
  const rows = await linkRows(() => db.reads.all(issueQueries.keysNamed, { keys }));
  const byKey = new Map(rows.map(row => [String(row.key), { id: String(row.issue_id), current: row.current === 1, currentKey: String(row.current_key) }]));
  const moved = new Map<string, string>();
  let changed = false;
  let routed = walk(operation, (key, field) => {
    const found = byKey.get(key);
    if (!found) return key;
    if (!found.current) moved.set(key, found.currentKey);
    const next = cursorFields.has(field) ? found.currentKey : found.id;
    if (next !== key) changed = true;
    return next;
  }) as Record<string, unknown>;
  if (!changed) return undefined;
  // A child's id extends its parent's id, so a child of a renamed parent takes the prefix of the parent's id.
  if (operation.op === 'create' && typeof routed.parent === 'string') routed = { ...routed, prefix: routed.parent.slice(0, routed.parent.indexOf('-')) };
  return { operation: routed as T, moved: [...moved].map(([from, to]) => ({ from, to })) };
}

// A rename with a prefix is rare, so the current keys of a whole store fit one read beside the operation, and the result
// is written with no read after it. A store past this many reads the keys its result names instead.
const keysAtOnce = 1000;

/** The current key of every renamed issue, read beside the operation, or undefined when the store holds too many to read at once. */
export async function readCurrentKeys(db: SqlExecutor): Promise<ReadonlyMap<string, string> | undefined> {
  const rows = await linkRows(() => db.reads.all(issueQueries.allCurrentKeys, { limit: keysAtOnce + 1 }));
  if (rows.length > keysAtOnce) return undefined;
  return new Map(rows.map(row => [String(row.issue_id), String(row.key)]));
}

/** The ids of renamed issues that a caller named directly: their current keys differ, so the caller learns where each moved. */
export function idsMoved(operation: { op: string }, keys: ReadonlyMap<string, string>): KeyMoved[] {
  if (!namesIssues(operation) || keys.size === 0) return [];
  return collect(operation, field => cursorFields.has(field)).flatMap(id => { const to = keys.get(id); return to === undefined || to === id ? [] : [{ from: id, to }]; });
}

/** Writes every issue a value names as its current key, from keys read beside the operation or, past that, read now. */
export async function presentKeys<T>(db: SqlExecutor, value: T, keys?: ReadonlyMap<string, string>): Promise<T> {
  if (keys !== undefined) return keys.size === 0 ? value : walk(value, id => keys.get(id) ?? id) as T;
  const ids = collect(value, () => false);
  if (ids.length === 0) return value;
  const rows = await linkRows(() => db.reads.all(issueQueries.currentKeys, { ids }));
  if (rows.length === 0) return value;
  const found = new Map(rows.map(row => [String(row.issue_id), String(row.key)]));
  return walk(value, id => found.get(id) ?? id) as T;
}

/** Writes an error's details with current keys, so a refusal names what the caller can use. */
export async function presentError(db: SqlExecutor, error: unknown): Promise<unknown> {
  if (!(error instanceof PolylinedbError) || error.details === undefined) return error;
  try {
    const details = await presentKeys(db, error.details);
    return details === error.details ? error : new PolylinedbError(error.code, error.message, error.status, details);
  } catch { return error; }
}

/** The id of the issue a key names, current or earlier, or undefined when no renamed issue has that key. */
export async function issueIdForKey(db: SqlExecutor, key: string): Promise<string | undefined> {
  const [row] = await linkRows(() => db.reads.all(issueQueries.keysNamed, { keys: [key] }));
  return typeof row?.issue_id === 'string' ? row.issue_id : undefined;
}
