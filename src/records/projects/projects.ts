// Owns the project names: the list with counts, and a rename of every issue and memory of one project in one write.
// Issue fields and memory content stay with their own domains; a rename changes only where a record belongs.
import { PolylinedbError, requireFields } from '../store/errors.ts';
import type { SqlExecutor } from '../store/sql.ts';
import { issueQueries } from '../store/issue-queries.ts';
import { recordingChanges } from '../store/changes-sql.ts';
import type { Actor } from '../../transition/index.ts';

export type ProjectOperation = { op: 'projects' } | { op: 'project_rename'; from: string; to: string };
export type ProjectCount = { project: string; issues: number; memories: number };
export type ProjectRename = { from: string; to: string; issues: number; memories: number };
export type ProjectResult = { projects: ProjectCount[] } | { renamed: ProjectRename };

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
    to: { ...nameSchema, description: 'The new project name. It may already have issues or memories; the two merge. At most 256 UTF-8 bytes, without control characters.' } }, ['from', 'to']),
};

export function parseProjectOperation(value: unknown): ProjectOperation {
  if (!value || typeof value !== 'object' || Array.isArray(value) || (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)) return invalid('Project operation must be a plain object');
  const input = value as Record<string, unknown>;
  if (input.op === 'projects') {
    requireFields(input, ['op'], ['op']);
    return { op: 'projects' };
  }
  if (input.op !== 'project_rename') return invalid('Unknown project operation');
  requireFields(input, ['op', 'from', 'to'], ['op', 'from', 'to']);
  const from = name(input.from, 'from');
  const to = name(input.to, 'to');
  if (from === to) return invalid('from and to must name different projects');
  return { op: 'project_rename', from, to };
}

function count(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw new PolylinedbError('invalid_store', 'Stored project count is invalid', 500);
  return value;
}

// One batch moves both kinds of record, so a reader never sees a project half renamed.
// The memories trigger refuses an UPDATE of project, which keeps an ordinary edit from moving a memory, so the rename
// writes each memory again under the same id with REPLACE. REPLACE fires no delete trigger, so the batch bumps the old
// project's memory revision itself; an observer of either project then reads its memory as stale.
// The memory version stays, because the title and body did not change.
async function rename(db: SqlExecutor, operation: Extract<ProjectOperation, { op: 'project_rename' }>, actor: Actor): Promise<ProjectRename> {
  // An agent writes only to the issue it holds; a rename reaches issues that other agents hold.
  if (actor.kind === 'agent') throw new PolylinedbError('agent_refused', 'An agent cannot rename a project. Ask a person to run project_rename.', 409);
  const now = new Date().toISOString();
  const { from, to } = operation;
  const result = await recordingChanges(db, actor.id).batch([
    { sql: 'UPDATE issues SET project = ?, project_v = project_v + 1, updated_at = ?, updated_by = ? WHERE project = ? RETURNING id', params: [to, now, actor.id, from] },
    { sql: `INSERT INTO project_memory_revisions(project,revision) SELECT ?,1 WHERE EXISTS(SELECT 1 FROM memories WHERE project = ?)
      ON CONFLICT(project) DO UPDATE SET revision = revision + 1`, params: [from, from] },
    { sql: `INSERT OR REPLACE INTO memories(id,sort_key,project,title,body,version,created_at,created_by,updated_at,updated_by)
      SELECT id,sort_key,?,title,body,version,created_at,created_by,?,? FROM memories WHERE project = ? ORDER BY sort_key RETURNING id`, params: [to, now, actor.id, from] },
  ]).catch((error: unknown) => {
    if (error instanceof Error && error.message.includes('memory_revision_not_exhausted')) throw new PolylinedbError('memory_revision_exhausted', 'Project memory revision reached its limit', 409);
    throw error;
  });
  const issues = result[0]?.rows.length;
  const memories = result[2]?.rows.length;
  if (issues === undefined || memories === undefined) throw new PolylinedbError('storage_error', 'Database omitted a project rename result', 503);
  return { from, to, issues, memories };
}

export async function executeProjectOperation(db: SqlExecutor, operation: ProjectOperation, actor: Actor): Promise<ProjectResult> {
  if (operation.op === 'project_rename') return { renamed: await rename(db, operation, actor) };
  return { projects: (await db.reads.all(issueQueries.projects, {})).map(row => ({ project: name(row.project, 'project'), issues: count(row.issues), memories: count(row.memories) })) };
}
