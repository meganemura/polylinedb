// Owns the owner's own tasks: the marks that make an issue one, the add and the list every client has, and the rule that only the pages change one.
// A task is an ordinary issue of one fixed project, so a store needs no new table; issue rows, versions and SQL writes stay with the issues domain.
import { executeOperation as executeIssue } from '../issues/issues.ts';
import type { Operation as IssueOperation } from '../issues/issues.ts';
import { PolylinedbError, requireFields } from '../store/errors.ts';
import { parseRequestId } from '../store/issue-id.ts';
import { issueQueries } from '../store/issue-queries.ts';
import { integer, invalid, issueRow, name, object, text, validated } from '../store/issue-record.ts';
import type { Issue } from '../store/issue-record.ts';
import type { SqlExecutor } from '../store/sql.ts';
import { readyLabel } from '../../transition/index.ts';
import type { Actor } from '../../transition/index.ts';

/** Where every task lives. The queries in issue-queries.json name the same label, and the list reads the tool and project by index. */
const place = { prefix: 'my', tool: 'my', project: 'personal' } as const;
export const myTaskLabel = 'my-task';
const duePrefix = 'due:';
const addedPrefix = 'added-by:';
const titleLimit = 200;
const shownTasks = 200;

export type MyTask = { id: string; title: string; note: string; due: string | null; priority: number; added_by: string | null; status: 'open' | 'done'; done_at: string | null };
/** The short name a person knows a store by: `local`, or the first label of the host that serves it. */
export const storeName = (hostname: string): string => /^(?:localhost|127\.0\.0\.1|\[?::1\]?)$/.test(hostname) ? 'local' : hostname.split('.')[0] || 'cloud';
/** `saved_to` names the store, so an agent that reaches two of them can say which one holds the task. */
export type MyTaskResult = { saved_to: string; task: MyTask } | { saved_to: string; tasks: MyTask[]; more: boolean };
/** Every client but the pages must say who adds the task; the owner's own needs no name. */
export type MyTaskOperation =
  | { op: 'my_task_add'; title: string; note?: string; due?: string; priority?: number; added_by?: string; request_id: string }
  | { op: 'my_task_list'; status: 'open' | 'done' };

const objectSchema = (properties: Record<string, unknown>, required: readonly string[] = []) => ({ type: 'object', properties, required, additionalProperties: false });
export const myTaskSchemas = {
  my_task_add: objectSchema({
    title: { type: 'string', minLength: 1, maxLength: titleLimit, description: 'One line.' },
    note: { type: 'string', minLength: 1, maxLength: 16384 },
    due: { type: 'string', pattern: '^[0-9]{4}-[0-9]{2}-[0-9]{2}$', description: 'A date, such as 2027-01-10.' },
    priority: { type: 'integer', minimum: 0, maximum: 4, default: 2 },
    added_by: { type: 'string', minLength: 1, maxLength: 64, description: 'Your agent name. The owner sees it on the task.' },
    request_id: { type: 'string', format: 'uuid' },
  }, ['title', 'added_by', 'request_id']),
  my_task_list: objectSchema({ status: { type: 'string', enum: ['open', 'done'], default: 'open' } }),
};

/** A calendar date, so 2027-02-30 is refused instead of moving to March. */
export function parseDue(value: unknown): string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return invalid('due must be a date such as 2027-01-10');
  const day = new Date(value + 'T00:00:00Z');
  if (!Number.isFinite(day.getTime()) || day.toISOString().slice(0, 10) !== value) return invalid('due must be a date that exists');
  return value;
}
export function parseTitle(value: unknown): string {
  const title = text(value, 'title').trim();
  if (title === '' || title.length > titleLimit || /[\n\r]/.test(title)) return invalid(`title must be one line of 1 through ${titleLimit} characters`);
  return title;
}
export function parseMyTaskOperation(value: unknown): MyTaskOperation {
  const input = object(value, 'operation');
  if (input.op === 'my_task_list') {
    requireFields(input, ['op', 'status'], ['op']);
    if (input.status !== undefined && input.status !== 'open' && input.status !== 'done') return invalid('status must be open or done');
    return { op: 'my_task_list', status: input.status === 'done' ? 'done' : 'open' };
  }
  requireFields(input, ['op', ...Object.keys(myTaskSchemas.my_task_add.properties)], ['op', ...myTaskSchemas.my_task_add.required]);
  const added_by = name(input.added_by, 'added_by').trim();
  if (added_by.length > 64) return invalid('added_by must be at most 64 characters');
  return { op: 'my_task_add', title: parseTitle(input.title), added_by,
    ...(input.note === undefined ? {} : { note: text(input.note, 'note') }),
    ...(input.due === undefined ? {} : { due: parseDue(input.due) }),
    ...(input.priority === undefined ? {} : { priority: integer(input.priority, 'priority', 0, 4) }),
    request_id: validated(parseRequestId, input.request_id) };
}

const marked = (labels: readonly string[], prefix: string): string | null => labels.find(label => label.startsWith(prefix))?.slice(prefix.length) ?? null;
export const taskBody = (title: string, note: string): string => note.trim() === '' ? title : `${title}\n\n${note}`;
/** The labels with another due date, or none. The other marks stay. */
export const withDue = (labels: readonly string[], due: string | null): string[] =>
  [...labels.filter(label => !label.startsWith(duePrefix)), ...(due === null ? [] : [duePrefix + due])];

export function myTask(issue: Issue): MyTask {
  const [title = '', ...rest] = issue.body.split('\n');
  return { id: issue.id, title, note: rest.join('\n').trim(), due: marked(issue.labels, duePrefix), priority: issue.priority, added_by: marked(issue.labels, addedPrefix),
    status: issue.status === 'closed' ? 'done' : 'open', done_at: issue.closed_at ?? null };
}

/** Open tasks by due date with undated ones last, or finished ones with the newest first. The query orders them, so a cut list still holds what is due first. */
export async function myTaskIssues(db: SqlExecutor, status: 'open' | 'done', limit = shownTasks): Promise<{ issues: Issue[]; more: boolean }> {
  const rows = status === 'open' ? await db.reads.all(issueQueries.myTasks, { limit: limit + 1 }) : await db.reads.all(issueQueries.myTasksDone, { limit: limit + 1 });
  return { issues: rows.slice(0, limit).map(issueRow), more: rows.length > limit };
}

export async function countMyTasks(db: SqlExecutor): Promise<number> {
  return Number((await db.reads.all(issueQueries.myTaskCount, {}))[0]?.total ?? 0);
}

/** What turns a task into an agent's work: an ordinary issue of `project` under the same key, marked ready, since the owner's press is the word agents wait for before they claim. The day stays, as the label agents read it from. */
export const givenAway = (issue: Issue, tool: string, project: string): Extract<IssueOperation, { op: 'update' }> => ({ op: 'update', id: issue.id, changes: [
  { field: 'tool', value: tool, expected: issue.versions.tool },
  { field: 'project', value: project, expected: issue.versions.project },
  { field: 'labels', value: [...issue.labels.filter(label => label !== myTaskLabel && label !== readyLabel && !label.startsWith(addedPrefix)), readyLabel], expected: issue.versions.labels },
] });

export async function executeMyTaskOperation(db: SqlExecutor, operation: MyTaskOperation, actor: Actor, savedTo: string): Promise<MyTaskResult> {
  if (operation.op === 'my_task_list') {
    const { issues, more } = await myTaskIssues(db, operation.status);
    return { saved_to: savedTo, tasks: issues.map(myTask), more };
  }
  const labels = withDue([myTaskLabel, ...(operation.added_by === undefined ? [] : [addedPrefix + operation.added_by])], operation.due ?? null);
  const result = await executeIssue(db, { op: 'create', ...place, request_id: operation.request_id, body: taskBody(operation.title, operation.note ?? ''), status: 'open', type: 'task',
    priority: operation.priority ?? 2, labels }, actor);
  if (!('issue' in result)) throw new PolylinedbError('storage_error', 'The task is unavailable', 500);
  return { saved_to: savedTo, task: myTask(result.issue) };
}

// Every field that names the issue a write changes. blocker_id and discovered_from only point at one, so an agent's work may name a task there.
const written = ['id', 'issue_id', 'dependent_id', 'later_id', 'earlier_id', 'parent', 'work', 'work_id', 'target'] as const;

/**
 * Refuses a write that names one of the owner's tasks, unless a page sends it, and for everybody a write that makes or unmakes one.
 * A task is one from its creation, so a read before the write decides it: no other write can turn an issue into a task in between.
 */
export async function guardMyTasks(db: SqlExecutor, operation: { op: string }, screen: boolean): Promise<void> {
  const input = operation as Record<string, unknown>;
  const marks = (labels: unknown) => Array.isArray(labels) && labels.includes(myTaskLabel);
  if (operation.op === 'create' && (marks(input.labels) || (input.tool === place.tool && input.project === place.project))) throw new PolylinedbError('invalid_input', `The project ${place.project} and the label ${myTaskLabel} belong to the owner's tasks. Add one with my_task_add.`, 400);
  const relabel = operation.op === 'update' ? (input.changes as Extract<IssueOperation, { op: 'update' }>['changes']).find(change => change.field === 'labels') : undefined;
  if (operation.op === 'project_rename') {
    if ((input.from === place.project || input.to === place.project) && (await countAll(db)) > 0) throw new PolylinedbError('invalid_input', `The project ${place.project} holds the owner's tasks and keeps its name.`, 400);
    return;
  }
  const ids = written.flatMap(field => typeof input[field] === 'string' && (input[field] as string).startsWith(place.prefix + '-') ? [input[field] as string] : []);
  const own = ids.length > 0 && (await db.reads.all(issueQueries.myTasksNamed, { ids })).length > 0;
  if (own && !screen) throw new PolylinedbError('owner_task', "This is the owner's own task. You can add and list these, and only the owner changes one, on the My tasks page.", 403);
  // The page gives a task to agents by taking the label off and naming another project in the same write, so none is left between the two.
  const given = own && relabel !== undefined && !marks(relabel.value)
    && (input.changes as { field: string; value: unknown }[]).some(change => change.field === 'project' && change.value !== place.project);
  if (relabel !== undefined && marks(relabel.value) !== own && !given) throw new PolylinedbError('invalid_input', `The label ${myTaskLabel} cannot be added to an issue or taken from one.`, 400);
}
async function countAll(db: SqlExecutor): Promise<number> {
  return (await db.reads.all(issueQueries.myTasksDone, { limit: 1 })).length + await countMyTasks(db);
}
