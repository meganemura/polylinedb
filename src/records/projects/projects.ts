// Owns the project names: the list with counts, and a rename of every issue and memory of one project in one write,
// which leaves the old name as a link and can give the moved issues keys of a new prefix.
// Issue fields and memory content stay with their own domains; a rename changes only where a record belongs and what it is called.
import { PolylinedbError, requireFields } from '../store/errors.ts';
import type { SqlExecutor, SqlStatement } from '../store/sql.ts';
import { issueQueries } from '../store/issue-queries.ts';
import { recordingChanges } from '../store/changes-sql.ts';
import { issueSortKey, parsePrefix } from '../store/issue-id.ts';
import type { Actor } from '../../transition/index.ts';

export type ProjectOperation = { op: 'projects' } | { op: 'project_rename'; from: string; to: string; prefix?: string };
export type ProjectCount = { project: string; issues: number; memories: number };
export type ProjectMoveLink = { project: string; moved_to: string };
export type RenamedKey = { from: string; to: string };
export type ProjectRename = { from: string; to: string; issues: number; memories: number; keys?: RenamedKey[] };
export type ProjectResult = { projects: ProjectCount[]; moves: ProjectMoveLink[] } | { renamed: ProjectRename };

const invalid = (message: string): never => { throw new PolylinedbError('invalid_input', message, 400); };
function name(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.trim().length === 0 || new TextEncoder().encode(value).length > 256 || /\p{Cc}/u.test(value)) return invalid(`${label} must be 1 through 256 UTF-8 bytes without control characters`);
  return value;
}
const nameSchema = { type: 'string', minLength: 1, maxLength: 256, description: 'At most 256 UTF-8 bytes, without control characters.' };
const objectSchema = (properties: Record<string, unknown>, required: readonly string[]) => ({ type: 'object', properties, required, additionalProperties: false });
export const projectSchemas = {
  projects: objectSchema({}, []),
  project_rename: objectSchema({ from: { ...nameSchema, description: 'The project to rename. At most 256 UTF-8 bytes, without control characters.' },
    to: { ...nameSchema, description: 'The new project name. It may already have issues or memories; the two merge. At most 256 UTF-8 bytes, without control characters.' },
    prefix: { type: 'string', pattern: '^[a-z][a-z0-9]{0,15}$', description: 'Give every moved issue whose key has another prefix a new key with this prefix, as a new issue gets one. The old keys keep leading to the issues.' } }, ['from', 'to']),
};

export function parseProjectOperation(value: unknown): ProjectOperation {
  if (!value || typeof value !== 'object' || Array.isArray(value) || (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)) return invalid('Project operation must be a plain object');
  const input = value as Record<string, unknown>;
  if (input.op === 'projects') {
    requireFields(input, ['op'], ['op']);
    return { op: 'projects' };
  }
  if (input.op !== 'project_rename') return invalid('Unknown project operation');
  requireFields(input, ['op', 'from', 'to', 'prefix'], ['op', 'from', 'to']);
  const from = name(input.from, 'from');
  const to = name(input.to, 'to');
  if (from === to && input.prefix === undefined) return invalid('from and to must name different projects, unless prefix renames the keys in place');
  if (input.prefix === undefined) return { op: 'project_rename', from, to };
  let prefix: string;
  try { prefix = parsePrefix(input.prefix); } catch (error) { return invalid(error instanceof Error ? error.message : 'Invalid prefix'); }
  return { op: 'project_rename', from, to, prefix };
}

function count(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw new PolylinedbError('invalid_store', 'Stored project count is invalid', 500);
  return value;
}

type KeyPlan = { prefix: string; issues: number; read: number; last: number; keys: { id: string; from: string; key: string; sort: string }[] };
// Each top-level issue of the project whose key has another prefix gets the next number of the prefix, in key order, and
// its descendants keep their places under it in any project. A child whose parent stays keeps its key under that parent.
async function planKeys(db: SqlExecutor, project: string, prefix: string): Promise<KeyPlan> {
  const [issues, descendants, counter] = await db.batch([
    { sql: `SELECT issues.id, issues.parent_id, COALESCE(issue_keys.key, issues.id) AS key FROM issues
      LEFT JOIN issue_keys ON issue_keys.issue_id = issues.id AND issue_keys.current = 1 WHERE issues.project = ? ORDER BY issues.sort_key`, params: [project] },
    { sql: `SELECT issues.id, COALESCE(issue_keys.key, issues.id) AS key FROM issues
      LEFT JOIN issue_keys ON issue_keys.issue_id = issues.id AND issue_keys.current = 1
      WHERE issues.parent_id IS NOT NULL AND EXISTS(SELECT 1 FROM issues AS root WHERE root.project = ? AND root.parent_id IS NULL AND issues.id LIKE root.id || '.%')
      ORDER BY issues.sort_key`, params: [project] },
    { sql: 'SELECT last_number FROM counters WHERE scope = ?', params: [prefix] },
  ]);
  const rows = issues?.rows ?? [];
  const read = Number(counter?.rows[0]?.last_number ?? 0);
  const roots = rows.filter(row => row.parent_id === null && !String(row.key).startsWith(`${prefix}-`));
  const keys: KeyPlan['keys'] = [];
  let last = read;
  for (const root of roots) {
    const id = String(root.id); const from = String(root.key); const key = `${prefix}-${++last}`;
    keys.push({ id, from, key, sort: issueSortKey(key) });
    for (const row of descendants?.rows ?? []) {
      const child = String(row.id); const childKey = String(row.key);
      if (!child.startsWith(`${id}.`) || !childKey.startsWith(`${from}.`)) continue;
      const renamed = key + childKey.slice(from.length);
      keys.push({ id: child, from: childKey, key: renamed, sort: issueSortKey(renamed) });
    }
  }
  if (!Number.isSafeInteger(last) || last > 9007199254740991) throw new PolylinedbError('counter_exhausted', 'The issue counter has reached its limit', 409);
  return { prefix, issues: rows.length, read, last, keys };
}

// One batch moves both kinds of record, so a reader never sees a project half renamed.
// The memories trigger refuses an UPDATE of project, which keeps an ordinary edit from moving a memory, so the rename
// writes each memory again under the same id with REPLACE. REPLACE fires no delete trigger, so the batch bumps the old
// project's memory revision itself; an observer of either project then reads its memory as stale.
// The memory version stays, because the title and body did not change.
// The old name stays as a link to the new one. See docs/adr/0027-moved-projects-and-keys.md.
async function rename(db: SqlExecutor, operation: Extract<ProjectOperation, { op: 'project_rename' }>, actor: Actor): Promise<ProjectRename> {
  // An agent writes only to the issue it holds; a rename reaches issues that other agents hold.
  if (actor.kind === 'agent') throw new PolylinedbError('agent_refused', 'An agent cannot rename a project. Ask a person to run project_rename.', 409);
  const now = new Date().toISOString();
  const { from, to, prefix } = operation;
  // A repeat of a done rename names a moved name that leads to to: nothing is left to move, and only a prefix has work.
  if (from === to && prefix === undefined) return { from, to, issues: 0, memories: 0 };
  const moving = from !== to;
  const plan = prefix === undefined ? undefined : await planKeys(db, from, prefix);
  const json = JSON.stringify(plan?.keys ?? []);
  const keyStatements: SqlStatement[] = plan === undefined || plan.keys.length === 0 ? [] : [
    // The counter moves past the new keys only while it and the project are as the plan read them. Otherwise the value 0
    // breaks the counter's check and the whole batch rolls back, so no issue gets a key that another write also gave.
    { sql: `INSERT INTO counters(scope, last_number) SELECT ?, CASE WHEN (SELECT COUNT(*) FROM issues WHERE project = ?) = ? THEN ? ELSE 0 END WHERE true
      ON CONFLICT(scope) DO UPDATE SET last_number = CASE WHEN last_number = ? AND (SELECT COUNT(*) FROM issues WHERE project = ?) = ? THEN ? ELSE 0 END`,
      params: [plan.prefix, from, plan.issues, plan.last, plan.read, from, plan.issues, plan.last] },
    { sql: `INSERT INTO issue_keys(key, issue_id, current) SELECT json_extract(value, '$.id'), json_extract(value, '$.id'), 0 FROM json_each(?)
      WHERE NOT EXISTS(SELECT 1 FROM issue_keys WHERE issue_id = json_extract(value, '$.id'))`, params: [json] },
    { sql: `UPDATE issue_keys SET current = 0 WHERE current = 1 AND issue_id IN (SELECT json_extract(value, '$.id') FROM json_each(?))`, params: [json] },
    { sql: `INSERT INTO issue_keys(key, issue_id, current) SELECT json_extract(value, '$.key'), json_extract(value, '$.id'), 1 FROM json_each(?)`, params: [json] },
    { sql: `UPDATE issues SET sort_key = (SELECT json_extract(value, '$.sort') FROM json_each(?) WHERE json_extract(value, '$.id') = issues.id)
      WHERE id IN (SELECT json_extract(value, '$.id') FROM json_each(?))`, params: [json, json] },
  ];
  const result = await recordingChanges(db, actor.id).batch([
    ...keyStatements,
    ...(moving ? [{ sql: 'UPDATE issues SET project = ?, project_v = project_v + 1, updated_at = ?, updated_by = ? WHERE project = ? RETURNING id', params: [to, now, actor.id, from] },
    { sql: `INSERT INTO project_memory_revisions(project,revision) SELECT ?,1 WHERE EXISTS(SELECT 1 FROM memories WHERE project = ?)
      ON CONFLICT(project) DO UPDATE SET revision = revision + 1`, params: [from, from] },
    { sql: `INSERT OR REPLACE INTO memories(id,sort_key,project,title,body,version,created_at,created_by,updated_at,updated_by)
      SELECT id,sort_key,?,title,body,version,created_at,created_by,?,? FROM memories WHERE project = ? ORDER BY sort_key RETURNING id`, params: [to, now, actor.id, from] },
    // The roles trigger refuses an UPDATE of project, so the rename writes each role under the new name and drops the
    // old row. A plain INSERT refuses a slug the destination already holds, which rolls the whole rename back.
    // A hold keeps its hold_id, so REPLACE moves it in place and fires no update trigger, which keeps an ended hold as it was.
    { sql: 'INSERT INTO roles(project,slug,title,charter,reports_to,version,created_at,created_by,updated_at,updated_by) SELECT ?,slug,title,charter,reports_to,version,created_at,created_by,?,? FROM roles WHERE project = ? ORDER BY slug', params: [to, now, actor.id, from] },
    { sql: `INSERT OR REPLACE INTO role_holds(hold_id,project,slug,actor,agent_label,session_id,started_at,ended_at,end_reason,payload,report_kind,report_text,waiting_on,next_wake_at,reported_at)
      SELECT hold_id,?,slug,actor,agent_label,session_id,started_at,ended_at,end_reason,payload,report_kind,report_text,waiting_on,next_wake_at,reported_at FROM role_holds WHERE project = ? ORDER BY hold_id`, params: [to, from] },
    { sql: 'DELETE FROM roles WHERE project = ?', params: [from] },
    { sql: 'UPDATE team_requests SET project = ?, updated_at = ? WHERE project = ?', params: [to, now, from] },
    { sql: 'UPDATE team_knowledge SET project = ?, updated_at = ?, updated_by = ? WHERE project = ?', params: [to, now, actor.id, from] },
    { sql: 'UPDATE team_notifications SET project = ? WHERE project = ?', params: [to, from] },
    { sql: 'INSERT OR REPLACE INTO team_read_cursors(project, recipient_role, acked_seq, updated_at) SELECT ?, recipient_role, acked_seq, updated_at FROM team_read_cursors WHERE project = ?', params: [to, from] },
    { sql: 'DELETE FROM team_read_cursors WHERE project = ?', params: [from] },
    // to is a project again, every name that led to from now leads to to, and so does from: each old name is one hop.
    { sql: 'DELETE FROM project_moves WHERE project = ?', params: [to] },
    { sql: 'UPDATE project_moves SET moved_to = ? WHERE moved_to = ?', params: [to, from] },
    { sql: `INSERT INTO project_moves(project, moved_to, moved_at, moved_by) VALUES (?, ?, ?, ?)
      ON CONFLICT(project) DO UPDATE SET moved_to = excluded.moved_to, moved_at = excluded.moved_at, moved_by = excluded.moved_by`, params: [from, to, now, actor.id] }] : []),
  ]).catch((error: unknown) => {
    if (error instanceof Error && /room_project_(collision|reserved)/.test(error.message)) throw new PolylinedbError('rename_conflict', 'The destination belongs to another board or is a reserved room alias.', 409, { from, to });
    if (error instanceof Error && error.message.includes('memory_revision_not_exhausted')) throw new PolylinedbError('memory_revision_exhausted', 'Project memory revision reached its limit', 409);
    if (error instanceof Error && error.message.includes('counter_not_exhausted')) throw new PolylinedbError('rename_conflict', 'The project or the prefix counter changed during the rename. Run it again.', 409);
    if (error instanceof Error && error.message.includes('issue_key_taken')) throw new PolylinedbError('rename_conflict', 'A new key is already taken. Run the rename again.', 409);
    // Two projects that each hold a role of one slug cannot merge: the rename would have to drop one charter.
    if (error instanceof Error && /UNIQUE constraint failed: roles\./.test(error.message)) throw new PolylinedbError('rename_conflict', 'Both projects hold a role with the same slug. Rename or retire one role first.', 409, { from, to });
    throw error;
  });
  const issues = moving ? result[keyStatements.length]?.rows.length : 0;
  const memories = moving ? result[keyStatements.length + 2]?.rows.length : 0;
  if (issues === undefined || memories === undefined) throw new PolylinedbError('storage_error', 'Database omitted a project rename result', 503);
  return { from, to, issues, memories, ...(plan === undefined ? {} : { keys: plan.keys.map(key => ({ from: key.from, to: key.key })) }) };
}

export async function executeProjectOperation(db: SqlExecutor, operation: ProjectOperation, actor: Actor): Promise<ProjectResult> {
  if (operation.op === 'project_rename') return { renamed: await rename(db, operation, actor) };
  const [projects, moves] = await Promise.all([db.reads.all(issueQueries.projects, {}), db.reads.all(issueQueries.projectMoves, {})]);
  return {
    projects: projects.map(row => ({ project: name(row.project, 'project'), issues: count(row.issues), memories: count(row.memories) })),
    moves: moves.map(row => ({ project: name(row.project, 'project'), moved_to: name(row.moved_to, 'moved_to') })),
  };
}
export { followProject, idsMoved, issueIdForKey, namesIssues, presentError, presentKeys, readCurrentKeys, routeKeys, routeProject } from './links.ts';
export type { KeyMoved, Notes, ProjectMoved } from './links.ts';
