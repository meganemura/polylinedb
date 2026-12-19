// Owns the role operations and the team summary: a project's standing roles, who holds each one, and what each one
// waits on. The DDL lives in roles-sql.ts; the claim run rules it reads live in the transition module.
// A role grants nothing: no gate reads this file, and holding a role never bypasses the agent write gate.
import { PolylinedbError, requireFields } from '../store/errors.ts';
import type { SqlExecutor, SqlStatement } from '../store/sql.ts';
import { parseRequestId } from '../store/issue-id.ts';
import { issueQueries } from '../store/issue-queries.ts';
import { decideReplay, quietAfterSeconds, runState, runStates, statuses } from '../../transition/index.ts';
import type { Actor, Run, RunState, Status } from '../../transition/index.ts';
import { charterLimit, endReasonLimit, holdReportKinds, reportLineLimit, roleLabel, slugPattern, titleLimit, wakeHorizonSeconds } from './roles-sql.ts';
import type { HoldReportKind } from './roles-sql.ts';

export type Role = { project: string; slug: string; title: string; charter: string; reports_to: string | null;
  version: number; created_at: string; created_by: string; updated_at: string; updated_by: string };
/** The newest line a holder wrote. `at` is the store's clock, so a caller cannot backdate it. */
export type HoldReport = { kind: HoldReportKind; text: string; waiting_on: string | null; next_wake_at: number | null; at: number };
/** One turn at a role. A hold is never deleted, so the holds of a role are its holder history. */
export type Hold = { hold_id: string; project: string; slug: string; actor: string; agent_label: string | null; session_id: string;
  started_at: string; ended_at: string | null; end_reason: string | null; report: HoldReport | null };
/** What a holder shows to report or leave: the role, the hold, and the session that opened it. */
export type HoldProof = { project: string; slug: string; hold_id: string; session_id: string };
/** The receipt of one role creation: the project it was created in, which a later rename may move. */
export type RoleRequest = { request_id: string; actor: string; payload: string; project: string; slug: string };
/** An issue under a role, named by the `role:<slug>` label it carries. `run` is set while a live claim holds it. */
export type OwnedIssue = { id: string; title: string; status: Status; priority: number; run: Run | null };
export type OwnedCounts = { open: number; in_progress: number; claimed: number };

/**
 * A role's state, worst first. The order is the row order of the board and the order these rules are read in.
 * `unheld` nobody holds it · `stopped` the holder said it stopped · `errored` a live claim of its issues reported an
 * error · `quiet` the holder has said nothing and its issues have not moved · `waiting` the holder or one of its runs
 * waits · `idle` the holder has nothing to do · `working`.
 */
export const teamStates = ['unheld', 'stopped', 'errored', 'quiet', 'waiting', 'idle', 'working'] as const;
export type TeamState = typeof teamStates[number];
/** The states a person acts on. The summary counts these so a lead reads one number before any row. */
export const attentionStates = ['unheld', 'stopped', 'errored', 'quiet', 'waiting'] as const satisfies readonly TeamState[];
export type TeamAttention = Record<typeof attentionStates[number], number>;
export type TeamRow = { slug: string; title: string; reports_to: string | null; state: TeamState; holder: Hold | null;
  owned: OwnedCounts; runs: Record<RunState, number>; last_activity: number | null };
export type TeamSummary = { project: string; observed_at: number; attention: TeamAttention; roles: TeamRow[]; more: boolean };

export type RolePut = { op: 'role_put'; project: string; slug: string; title: string; charter: string; reports_to?: string; expected?: number; request_id: string };
export type RoleShow = { op: 'role_show'; project: string; slug: string; after?: string };
export type RoleList = { op: 'role_list'; project: string };
export type RoleHold = { op: 'role_hold'; project: string; slug: string; session_id: string; agent_label?: string; request_id: string; replace?: true; reason?: string };
export type RoleReport = { op: 'role_report'; hold_proof: HoldProof; kind: HoldReportKind; text: string; waiting_on?: string; next_wake_at?: number; request_id: string };
export type RoleLeave = { op: 'role_leave'; hold_proof: HoldProof; reason: string; request_id: string };
export type RoleOperation = RolePut | RoleShow | RoleList | RoleHold | RoleReport | RoleLeave;
export type RoleDetail = { role: Role; holder: Hold | null; history: Hold[]; next_cursor: string | null; owned: OwnedIssue[]; owned_more: number };
export type RoleResult = { role: Role } | RoleDetail | { team: TeamSummary } | { hold: Hold };

/** A project holds few roles, and a role few open holds; past these the read says `more` rather than growing. */
const roleLimit = 200;
const historyLimit = 20;
const ownedLimit = 50;
/** A board read never scans a whole store: it reads the role-labeled issues of one project, bounded here. */
const ownedRowLimit = 2000;

const invalid = (message: string): never => { throw new PolylinedbError('invalid_input', message, 400); };
function text(value: unknown, label: string, bytes: number): string {
  if (typeof value !== 'string' || !value.trim() || value.includes('\u0000') || new TextEncoder().encode(value).length > bytes) return invalid(`${label} must be 1 through ${bytes} UTF-8 bytes`);
  return value;
}
function line(value: unknown, label: string, bytes: number): string {
  const result = text(value, label, bytes);
  if (/\p{Cc}/u.test(result)) return invalid(`${label} must be one line without control characters`);
  return result;
}
function name(value: unknown, label: string): string {
  return line(value, label, 256);
}
function integer(value: unknown, label: string, min = 1, max = Number.MAX_SAFE_INTEGER): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) return invalid(`${label} must be an integer from ${min} through ${max}`);
  return value;
}
export function parseRoleSlug(value: unknown): string {
  if (typeof value !== 'string' || !slugPattern.test(value)) return invalid('A role slug is 1 through 32 characters: a lowercase letter, then lowercase letters, digits, and hyphens');
  return value;
}
function uuid(value: unknown, label: string): string {
  try { return parseRequestId(value); } catch { return invalid(`${label} must be one lowercase UUID`); }
}
export function parseHoldProof(value: unknown): HoldProof {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return invalid('A hold proof must be a plain object');
  const input = value as Record<string, unknown>;
  requireFields(input, ['project', 'slug', 'hold_id', 'session_id'], ['project', 'slug', 'hold_id', 'session_id']);
  return { project: name(input.project, 'project'), slug: parseRoleSlug(input.slug), hold_id: uuid(input.hold_id, 'hold_id'), session_id: uuid(input.session_id, 'session_id') };
}

const uuidSchema = { type: 'string', pattern: '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' };
const nameSchema = { type: 'string', minLength: 1, maxLength: 256, description: 'At most 256 UTF-8 bytes, without control characters.' };
const slugSchema = { type: 'string', pattern: slugPattern.source, description: 'The role within the project, such as lead or research-3. It never changes.' };
const requestSchema = { ...uuidSchema, description: 'A new lowercase UUID for this call. A retry with the same UUID and arguments returns the same result.' };
const proofSchema = { type: 'object', additionalProperties: false, required: ['project', 'slug', 'hold_id', 'session_id'],
  properties: { project: nameSchema, slug: slugSchema, hold_id: uuidSchema, session_id: uuidSchema },
  description: 'The proof role_hold returned. Only the session that opened the hold may report or leave.' };
const objectSchema = (properties: Record<string, unknown>, required: readonly string[]) => ({ type: 'object', properties, required, additionalProperties: false });
export const roleSchemas = {
  role_put: objectSchema({ project: nameSchema, slug: slugSchema,
    title: { type: 'string', minLength: 1, maxLength: titleLimit, description: 'One line naming the role.' },
    charter: { type: 'string', minLength: 1, maxLength: charterLimit, description: 'The standing goal, the scope, and the conditions for success and for stopping. Markdown.' },
    reports_to: { ...slugSchema, description: 'The role this one reports to. It need not exist yet, and it is never this role.' },
    expected: { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER, description: 'The version role_show returned. With it the call edits the role; without it the call creates it.' },
    request_id: requestSchema }, ['project', 'slug', 'title', 'charter', 'request_id']),
  role_show: objectSchema({ project: nameSchema, slug: slugSchema,
    after: { ...uuidSchema, description: 'A next_cursor from an earlier role_show: the history continues before that hold.' } }, ['project', 'slug']),
  role_list: objectSchema({ project: nameSchema }, ['project']),
  role_hold: objectSchema({ project: nameSchema, slug: slugSchema,
    session_id: { ...uuidSchema, description: 'The caller session that will hold the role. Keep one UUID per session.' },
    agent_label: { type: 'string', minLength: 1, maxLength: 64, description: 'What the holder calls itself, such as codex-3. Attribution only.' },
    request_id: { ...requestSchema, description: 'A new lowercase UUID for this hold; it becomes the hold id. A retry with the same UUID and arguments returns the same hold.' },
    replace: { const: true, description: 'Take the role from the current holder. It needs reason, and the old hold ends with it.' },
    reason: { type: 'string', minLength: 1, maxLength: endReasonLimit, description: 'Why the current holder is replaced. Required with replace.' } },
  ['project', 'slug', 'session_id', 'request_id']),
  role_report: objectSchema({ hold_proof: proofSchema,
    kind: { type: 'string', enum: holdReportKinds, description: 'working: doing the work. waiting: blocked on someone. idle: nothing to do. stopped: the hold is not working.' },
    text: { type: 'string', minLength: 1, maxLength: reportLineLimit, description: 'One line on what the holder is doing. The newest line replaces the one before it.' },
    waiting_on: { type: 'string', minLength: 1, maxLength: reportLineLimit, description: 'One line naming who or what the holder waits on.' },
    next_wake_at: { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER, description: 'Unix seconds when the holder expects to look again. A future time, at most 30 days ahead.' },
    request_id: requestSchema }, ['hold_proof', 'kind', 'text', 'request_id']),
  role_leave: objectSchema({ hold_proof: proofSchema,
    reason: { type: 'string', minLength: 1, maxLength: endReasonLimit, description: 'Why the hold ends. It stays in the holder history.' },
    request_id: requestSchema }, ['hold_proof', 'reason', 'request_id']),
};

export function parseRoleOperation(value: unknown): RoleOperation {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return invalid('Role operation must be a plain object');
  if (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) return invalid('Role operation must be a plain object');
  const input = value as Record<string, unknown>;
  const op = Object.keys(roleSchemas).find(key => key === input.op);
  if (!op) return invalid('Unknown role operation');
  const definition = roleSchemas[op as keyof typeof roleSchemas];
  requireFields(input, ['op', ...Object.keys(definition.properties)], definition.required);
  switch (op) {
    case 'role_put': {
      const reports_to = input.reports_to === undefined ? undefined : parseRoleSlug(input.reports_to);
      const slug = parseRoleSlug(input.slug);
      if (reports_to === slug) return invalid('reports_to must name another role');
      return { op, project: name(input.project, 'project'), slug, title: line(input.title, 'title', titleLimit),
        charter: text(input.charter, 'charter', charterLimit), ...(reports_to === undefined ? {} : { reports_to }),
        ...(input.expected === undefined ? {} : { expected: integer(input.expected, 'expected') }), request_id: uuid(input.request_id, 'request_id') };
    }
    case 'role_show': return { op, project: name(input.project, 'project'), slug: parseRoleSlug(input.slug),
      ...(input.after === undefined ? {} : { after: uuid(input.after, 'after') }) };
    case 'role_list': return { op, project: name(input.project, 'project') };
    case 'role_hold': {
      if (input.replace !== undefined && input.replace !== true) return invalid('replace must be true when supplied');
      if ((input.replace === true) !== (input.reason !== undefined)) return invalid('replace needs reason, and reason applies only to replace');
      return { op, project: name(input.project, 'project'), slug: parseRoleSlug(input.slug), session_id: uuid(input.session_id, 'session_id'),
        ...(input.agent_label === undefined ? {} : { agent_label: line(input.agent_label, 'agent_label', 64) }),
        request_id: uuid(input.request_id, 'request_id'),
        ...(input.replace === true ? { replace: true as const, reason: line(input.reason, 'reason', endReasonLimit) } : {}) };
    }
    case 'role_report': {
      const kind = holdReportKinds.find(candidate => candidate === input.kind) ?? invalid(`kind must be one of ${holdReportKinds.join(', ')}`);
      return { op, hold_proof: parseHoldProof(input.hold_proof), kind, text: line(input.text, 'text', reportLineLimit),
        ...(input.waiting_on === undefined ? {} : { waiting_on: line(input.waiting_on, 'waiting_on', reportLineLimit) }),
        ...(input.next_wake_at === undefined ? {} : { next_wake_at: wakeTime(input.next_wake_at) }), request_id: uuid(input.request_id, 'request_id') };
    }
    case 'role_leave': return { op, hold_proof: parseHoldProof(input.hold_proof), reason: line(input.reason, 'reason', endReasonLimit), request_id: uuid(input.request_id, 'request_id') };
    default: return invalid('Unknown role operation');
  }
}

// A wake time is the caller's own declaration about the future, so it is bounded against the caller's clock. Every
// timestamp the store keeps comes from the store's clock instead, which no caller can set.
function wakeTime(value: unknown): number {
  const now = Math.floor(Date.now() / 1000);
  return integer(value, 'next_wake_at', now + 1, now + wakeHorizonSeconds);
}

const stored = (message: string): never => { throw new PolylinedbError('invalid_store', message, 500); };
export function roleRow(row: Record<string, unknown>): Role {
  try {
    return { project: name(row.project, 'project'), slug: parseRoleSlug(row.slug), title: line(row.title, 'title', titleLimit),
      charter: text(row.charter, 'charter', charterLimit), reports_to: row.reports_to === null ? null : parseRoleSlug(row.reports_to),
      version: integer(row.version, 'version'), created_at: name(row.created_at, 'created_at'), created_by: name(row.created_by, 'created_by'),
      updated_at: name(row.updated_at, 'updated_at'), updated_by: name(row.updated_by, 'updated_by') };
  } catch { return stored('Invalid stored role'); }
}
export function holdRow(row: Record<string, unknown>): Hold {
  try {
    const kind = row.report_kind === null ? null : holdReportKinds.find(candidate => candidate === row.report_kind) ?? stored('Invalid stored hold report');
    return { hold_id: uuid(row.hold_id, 'hold_id'), project: name(row.project, 'project'), slug: parseRoleSlug(row.slug),
      actor: name(row.actor, 'actor'), agent_label: row.agent_label === null ? null : line(row.agent_label, 'agent_label', 64),
      session_id: uuid(row.session_id, 'session_id'), started_at: name(row.started_at, 'started_at'),
      ended_at: row.ended_at === null ? null : name(row.ended_at, 'ended_at'),
      end_reason: row.end_reason === null ? null : line(row.end_reason, 'end_reason', endReasonLimit),
      report: kind === null ? null : { kind, text: line(row.report_text, 'report_text', reportLineLimit),
        waiting_on: row.waiting_on === null ? null : line(row.waiting_on, 'waiting_on', reportLineLimit),
        next_wake_at: row.next_wake_at === null ? null : integer(row.next_wake_at, 'next_wake_at'),
        at: integer(row.reported_at, 'reported_at', 0) } };
  } catch { return stored('Invalid stored hold'); }
}

export function roleRequestRow(row: Record<string, unknown>): RoleRequest {
  try {
    return { request_id: uuid(row.request_id, 'request_id'), actor: name(row.actor, 'actor'), payload: text(row.payload, 'payload', 65536),
      project: name(row.project, 'project'), slug: parseRoleSlug(row.slug) };
  } catch { return stored('Invalid stored role request'); }
}
/** A hold as its columns, for a store that writes one back from a snapshot. */
export function storedHoldColumns(hold: Hold & { payload: string }): Record<string, string | number | null> {
  return { hold_id: hold.hold_id, project: hold.project, slug: hold.slug, actor: hold.actor, agent_label: hold.agent_label,
    session_id: hold.session_id, started_at: hold.started_at, ended_at: hold.ended_at, end_reason: hold.end_reason, payload: hold.payload,
    report_kind: hold.report?.kind ?? null, report_text: hold.report?.text ?? null, waiting_on: hold.report?.waiting_on ?? null,
    next_wake_at: hold.report?.next_wake_at ?? null, reported_at: hold.report?.at ?? null };
}

// Every timestamp the store keeps is the store's own clock, as a claim's is, so a caller cannot backdate a hold.
const storeClock = "strftime('%Y-%m-%dT%H:%M:%fZ','now')";
const seconds = (value: unknown, label: string): number => integer(value, label, 0);
const status = (value: unknown): Status => statuses.find(candidate => candidate === value) ?? stored('Invalid stored status');
/** The first line of an issue body, which the board shows in place of the body. */
function titleLine(body: unknown): string {
  if (typeof body !== 'string') return stored('Invalid stored body');
  const first = body.split('\n', 1)[0]?.trim() ?? '';
  return first.length === 0 ? '(untitled)' : first.slice(0, 200);
}

const roleRead = (project: string, slug: string): SqlStatement => ({ sql: 'SELECT * FROM roles WHERE project = ? AND slug = ?', params: [project, slug] });
const openHoldRead = (project: string, slug: string): SqlStatement => ({ sql: 'SELECT * FROM role_holds WHERE project = ? AND slug = ? AND ended_at IS NULL', params: [project, slug] });
const holdRead = (hold_id: string): SqlStatement => ({ sql: 'SELECT * FROM role_holds WHERE hold_id = ?', params: [hold_id] });
const missing = (project: string, slug: string): never => { throw new PolylinedbError('role_not_found', 'Role not found in this project', 404, { project, slug }); };
function holder(rows: readonly Record<string, unknown>[] | undefined): Hold | null {
  const row = rows?.[0];
  return row === undefined ? null : holdRow(row);
}
function heldBy(rows: readonly Record<string, unknown>[] | undefined, code: 'role_held' | 'hold_conflict', message: string): never {
  throw new PolylinedbError(code, message, 409, { holder: holder(rows) });
}

async function put(db: SqlExecutor, operation: RolePut, actor: string): Promise<RoleResult> {
  const reports_to = operation.reports_to ?? null;
  if (operation.expected !== undefined) {
    const result = await db.batch([
      { sql: `UPDATE roles SET title = ?, charter = ?, reports_to = ?, version = version + 1, updated_at = ${storeClock}, updated_by = ?
        WHERE project = ? AND slug = ? AND version = ? AND version < 9007199254740991 RETURNING *`,
      params: [operation.title, operation.charter, reports_to, actor, operation.project, operation.slug, operation.expected] },
      roleRead(operation.project, operation.slug),
    ]);
    const changed = result[0]?.rows[0];
    if (changed) return { role: roleRow(changed) };
    const current = result[1]?.rows[0];
    if (!current) return missing(operation.project, operation.slug);
    const role = roleRow(current);
    if (role.version !== operation.expected) throw new PolylinedbError('role_conflict', 'Role changed; read it again before editing', 409, { role, expected: operation.expected });
    throw new PolylinedbError('role_version_exhausted', 'Role version reached its limit', 409, { role });
  }
  const payload = JSON.stringify(operation);
  const gate = 'NOT EXISTS (SELECT 1 FROM role_requests WHERE request_id = ?)';
  const result = await db.batch([
    { sql: `WITH clock(at) AS (SELECT ${storeClock})
      INSERT INTO roles(project,slug,title,charter,reports_to,version,created_at,created_by,updated_at,updated_by)
      SELECT ?,?,?,?,?,1,clock.at,?,clock.at,? FROM clock WHERE ${gate}`,
    params: [operation.project, operation.slug, operation.title, operation.charter, reports_to, actor, actor, operation.request_id] },
    { sql: `INSERT INTO role_requests(request_id,actor,payload,project,slug) SELECT ?,?,?,?,? WHERE ${gate}`,
      params: [operation.request_id, actor, payload, operation.project, operation.slug, operation.request_id] },
    { sql: 'SELECT * FROM role_requests WHERE request_id = ?', params: [operation.request_id] },
    roleRead(operation.project, operation.slug),
  ]).catch(async (error: unknown) => {
    if (!(error instanceof Error) || !/UNIQUE constraint failed: roles\./.test(error.message)) throw error;
    const [current] = await db.batch([roleRead(operation.project, operation.slug)]);
    const row = current?.rows[0];
    throw new PolylinedbError('role_exists', 'The project already has this role; supply expected to edit it', 409,
      row ? { role: roleRow(row) } : { project: operation.project, slug: operation.slug });
  });
  const request = result[2]?.rows[0];
  if (!request) throw new PolylinedbError('storage_error', 'Missing role creation receipt', 503);
  if (decideReplay(request, actor, payload) === 'request_conflict') throw new PolylinedbError('request_conflict', 'Request belongs to another actor or payload', 409);
  const row = result[3]?.rows[0];
  if (!row) return missing(operation.project, operation.slug);
  return { role: roleRow(row) };
}

async function hold(db: SqlExecutor, operation: RoleHold, actor: Actor): Promise<RoleResult> {
  const { project, slug, request_id } = operation;
  const payload = JSON.stringify(operation);
  const end: SqlStatement[] = operation.replace === true ? [{
    sql: `UPDATE role_holds SET ended_at = ${storeClock}, end_reason = ? WHERE project = ? AND slug = ? AND ended_at IS NULL AND hold_id <> ?`,
    params: [`replaced: ${operation.reason ?? ''}`, project, slug, request_id],
  }] : [];
  const result = await db.batch([
    ...end,
    { sql: `INSERT INTO role_holds(hold_id,project,slug,actor,agent_label,session_id,started_at,payload)
      SELECT ?,?,?,?,?,?,${storeClock},? WHERE EXISTS(SELECT 1 FROM roles WHERE project = ? AND slug = ?)
      AND NOT EXISTS(SELECT 1 FROM role_holds WHERE hold_id = ?) RETURNING *`,
    params: [request_id, project, slug, actor.id, operation.agent_label ?? null, operation.session_id, payload, project, slug, request_id] },
    holdRead(request_id),
    openHoldRead(project, slug),
    roleRead(project, slug),
  ]).catch(async (error: unknown) => {
    if (!(error instanceof Error) || !/UNIQUE constraint failed: role_holds_open|role_holds\.project/.test(error.message)) throw error;
    const [current] = await db.batch([openHoldRead(project, slug)]);
    return heldBy(current?.rows, 'role_held', 'Another session holds this role; pass replace with a reason to take it');
  });
  const opened = result[end.length]?.rows[0];
  if (opened) return { hold: holdRow(opened) };
  const stored = result[end.length + 1]?.rows[0];
  if (stored) {
    // The stored hold is the receipt: a replay must name the same role, actor, session, and label as the call that opened it.
    const hold = holdRow(stored);
    if (hold.project !== project || hold.slug !== slug || hold.actor !== actor.id || hold.session_id !== operation.session_id
      || hold.agent_label !== (operation.agent_label ?? null)) {
      throw new PolylinedbError('role_request_conflict', 'The request ID belongs to another hold', 409);
    }
    return { hold };
  }
  if (!result[end.length + 3]?.rows[0]) return missing(project, slug);
  const open = result[end.length + 2]?.rows;
  if (open?.length) return heldBy(open, 'role_held', 'Another session holds this role; pass replace with a reason to take it');
  throw new PolylinedbError('storage_error', 'The database refused a hold without a matching condition', 503);
}

async function report(db: SqlExecutor, operation: RoleReport): Promise<RoleResult> {
  const { project, slug, hold_id, session_id } = operation.hold_proof;
  const line = [operation.kind, operation.text, operation.waiting_on ?? null, operation.next_wake_at ?? null];
  const result = await db.batch([
    // A repeat of the same line writes nothing, so a retry after a lost response does not move the report time.
    { sql: `UPDATE role_holds SET report_kind = ?, report_text = ?, waiting_on = ?, next_wake_at = ?, reported_at = CAST(unixepoch() AS INTEGER)
      WHERE hold_id = ? AND project = ? AND slug = ? AND session_id = ? AND ended_at IS NULL
      AND NOT (report_kind IS ? AND report_text IS ? AND waiting_on IS ? AND next_wake_at IS ?) RETURNING *`,
    params: [...line, hold_id, project, slug, session_id, ...line] },
    holdRead(hold_id),
    openHoldRead(project, slug),
    roleRead(project, slug),
  ]);
  const changed = result[0]?.rows[0];
  if (changed) return { hold: holdRow(changed) };
  const stored = result[1]?.rows[0];
  if (stored) {
    const hold = holdRow(stored);
    if (hold.ended_at === null && hold.project === project && hold.slug === slug && hold.session_id === session_id
      && hold.report?.kind === operation.kind && hold.report.text === operation.text
      && hold.report.waiting_on === (operation.waiting_on ?? null) && hold.report.next_wake_at === (operation.next_wake_at ?? null)) return { hold };
  }
  if (!result[3]?.rows[0]) return missing(project, slug);
  return heldBy(result[2]?.rows, 'hold_conflict', 'That hold is not open for this session; read the role again');
}

async function leave(db: SqlExecutor, operation: RoleLeave): Promise<RoleResult> {
  const { project, slug, hold_id, session_id } = operation.hold_proof;
  const result = await db.batch([
    { sql: `UPDATE role_holds SET ended_at = ${storeClock}, end_reason = ?
      WHERE hold_id = ? AND project = ? AND slug = ? AND session_id = ? AND ended_at IS NULL RETURNING *`,
    params: [operation.reason, hold_id, project, slug, session_id] },
    holdRead(hold_id),
    openHoldRead(project, slug),
    roleRead(project, slug),
  ]);
  const changed = result[0]?.rows[0];
  if (changed) return { hold: holdRow(changed) };
  const stored = result[1]?.rows[0];
  // A repeat of the call that ended the hold returns that hold: the end reason and the session say it was this call.
  if (stored) {
    const hold = holdRow(stored);
    if (hold.project === project && hold.slug === slug && hold.session_id === session_id && hold.end_reason === operation.reason) return { hold };
  }
  if (!result[3]?.rows[0]) return missing(project, slug);
  return heldBy(result[2]?.rows, 'hold_conflict', 'That hold is not open for this session; read the role again');
}

/** The claim run of one owned issue, from the lease and its newest report, by the same rules a claim read uses. */
function ownedRun(row: Record<string, unknown>): Run | null {
  if (row.acquired_at === null || row.acquired_at === undefined) return null;
  const last = row.report_kind === null || row.report_kind === undefined ? null
    : { kind: String(row.report_kind), text: String(row.report_text ?? ''), at: seconds(row.report_at, 'report_at') };
  const lease = { acquired_at: seconds(row.acquired_at, 'acquired_at'), expires_at: seconds(row.expires_at, 'expires_at'),
    released_at: row.released_at === null || row.released_at === undefined ? null : seconds(row.released_at, 'released_at') };
  const activity = last === null ? null : { kind: (['working', 'blocked', 'error', 'done'] as const).find(kind => kind === last.kind) ?? 'working', text: last.text, at: last.at };
  return runState(lease, activity, seconds(row.observed_at, 'observed_at'));
}

const emptyRuns = (): Record<RunState, number> => Object.fromEntries(runStates.map(state => [state, 0])) as Record<RunState, number>;

/** The rules, worst first. The first one that holds names the state, so the table is both the decision and the order. */
type StateFacts = { held: boolean; report: HoldReport | null; runs: Record<RunState, number>; idleFor: number | null; observedAt?: number };
const stateRules: readonly { state: TeamState; holds: (facts: StateFacts) => boolean }[] = [
  { state: 'unheld', holds: facts => !facts.held },
  { state: 'stopped', holds: facts => facts.report?.kind === 'stopped' },
  { state: 'errored', holds: facts => facts.runs.errored > 0 },
  // As with a claim run, only working turns quiet with time: a holder that said nothing, or last said working, and whose
  // issues have not moved for the quiet window has most likely stopped, and the board exists to show that before a person
  // finds it out. A holder that named a wake time and missed it by the same window is quiet whatever it last said.
  { state: 'quiet', holds: facts => ((facts.report === null || facts.report.kind === 'working') && facts.idleFor !== null && facts.idleFor >= quietAfterSeconds)
    || (facts.report?.next_wake_at != null && facts.observedAt !== undefined && facts.observedAt - facts.report.next_wake_at >= quietAfterSeconds) },
  { state: 'waiting', holds: facts => facts.report?.kind === 'waiting' || facts.runs.waiting > 0 },
  { state: 'idle', holds: facts => facts.report?.kind === 'idle' },
  { state: 'working', holds: () => true },
];
export function teamStateOf(facts: StateFacts): TeamState {
  return stateRules.find(rule => rule.holds(facts))?.state ?? 'working';
}

const stateOrder = new Map(teamStates.map((state, index) => [state, index]));
const compareText = (left: string, right: string): number => left < right ? -1 : left > right ? 1 : 0;

/**
 * The team summary of one project: every role with its holder, what it owns, and the state the board sorts by.
 * It reads the roles, the open holds, and the role-labeled issues of that project; it never reads another project.
 */
export async function teamSummary(db: SqlExecutor, project: string): Promise<TeamSummary> {
  const [roles, holds, counts, runs] = await Promise.all([
    db.reads.all(issueQueries.roleList, { project, limit: roleLimit + 1 }),
    db.reads.all(issueQueries.roleHoldsOpen, { project, limit: roleLimit + 1 }),
    db.reads.all(issueQueries.roleOwnedCounts, { project, limit: roleLimit + 1 }),
    db.reads.all(issueQueries.roleOwnedRuns, { project, limit: ownedRowLimit }),
  ]);
  const observed_at = Math.max(0, ...counts.map(row => seconds(row.observed_at, 'observed_at')), ...runs.map(row => seconds(row.observed_at, 'observed_at')),
    Math.floor(Date.now() / 1000));
  const openHolds = new Map(holds.map(row => { const hold = holdRow(row); return [hold.slug, hold]; }));
  const countsBySlug = new Map(counts.map(row => [String(row.role_label).slice('role:'.length), row]));
  const runsBySlug = new Map<string, Record<RunState, number>>();
  for (const row of runs) {
    const slug = String(row.role_label).slice('role:'.length);
    const run = ownedRun(row);
    if (run === null) continue;
    const tally = runsBySlug.get(slug) ?? emptyRuns();
    tally[run.state] += 1;
    runsBySlug.set(slug, tally);
  }
  const rows = roles.slice(0, roleLimit).map((source): TeamRow => {
    const role = roleRow(source);
    const holder = openHolds.get(role.slug) ?? null;
    const owned = countsBySlug.get(role.slug);
    const claimChanged = owned === undefined ? 0 : seconds(owned.claim_changed_at, 'claim_changed_at');
    const startedAt = holder === null ? 0 : Math.floor(Date.parse(holder.started_at) / 1000);
    const activity = Math.max(claimChanged, Number.isFinite(startedAt) ? startedAt : 0, holder?.report?.at ?? 0);
    const tally = runsBySlug.get(role.slug) ?? emptyRuns();
    const facts: StateFacts = { held: holder !== null, report: holder?.report ?? null, runs: tally,
      idleFor: activity === 0 ? null : observed_at - activity, observedAt: observed_at };
    return { slug: role.slug, title: role.title, reports_to: role.reports_to, state: teamStateOf(facts), holder,
      owned: { open: owned === undefined ? 0 : seconds(owned.open_count, 'open_count'), in_progress: owned === undefined ? 0 : seconds(owned.in_progress_count, 'in_progress_count'),
        claimed: owned === undefined ? 0 : seconds(owned.claimed_count, 'claimed_count') },
      runs: tally, last_activity: activity === 0 ? null : activity };
  }).sort((left, right) => (stateOrder.get(left.state) ?? 0) - (stateOrder.get(right.state) ?? 0) || compareText(left.slug, right.slug));
  const attention = Object.fromEntries(attentionStates.map(state => [state, rows.filter(row => row.state === state).length])) as TeamAttention;
  return { project, observed_at, attention, roles: rows, more: roles.length > roleLimit || runs.length >= ownedRowLimit };
}

/** The projects that hold roles, with how many each holds, so a view with no project named opens on all of them. */
export async function roleProjects(db: SqlExecutor, limit = roleLimit): Promise<{ project: string; roles: number }[]> {
  const rows = await db.reads.all(issueQueries.roleProjects, { limit });
  return rows.map(row => ({ project: name(row.project, 'project'), roles: seconds(row.roles, 'roles') }));
}

/** One role with its holder, its holder history, and the issues its label owns. */
export async function roleDetail(db: SqlExecutor, project: string, slug: string, after?: string): Promise<RoleDetail> {
  const [roles, holds, history, owned] = await Promise.all([
    db.reads.all(issueQueries.roleShow, { project, slug }),
    db.reads.all(issueQueries.roleHold, { project, slug }),
    db.reads.all(issueQueries.roleHistory, { project, slug, after: after ?? null, limit: historyLimit + 1 }),
    db.reads.all(issueQueries.roleOwned, { project, label: roleLabel(slug), limit: ownedLimit }),
  ]);
  const row = roles[0];
  if (!row) return missing(project, slug);
  const shown = history.slice(0, historyLimit).map(holdRow);
  const total = owned[0] === undefined ? 0 : seconds(owned[0].total, 'total');
  return { role: roleRow(row), holder: holder(holds), history: shown,
    next_cursor: history.length > historyLimit ? shown.at(-1)?.hold_id ?? null : null,
    owned: owned.map(issue => ({ id: String(issue.issue_id), title: titleLine(issue.body), status: status(issue.status),
      priority: seconds(issue.priority, 'priority'), run: ownedRun(issue) })),
    owned_more: Math.max(0, total - owned.length) };
}

export function executeRoleOperation(db: SqlExecutor, operation: RoleOperation, actor: Actor): Promise<RoleResult> {
  switch (operation.op) {
    case 'role_put': { name(actor.id, 'actor'); return put(db, operation, actor.id); }
    case 'role_hold': { name(actor.id, 'actor'); return hold(db, operation, actor); }
    case 'role_report': { name(actor.id, 'actor'); return report(db, operation); }
    case 'role_leave': { name(actor.id, 'actor'); return leave(db, operation); }
    case 'role_show': return roleDetail(db, operation.project, operation.slug, operation.after);
    case 'role_list': return teamSummary(db, operation.project).then(team => ({ team }));
  }
}

export { holdReportKinds, roleLabel, slugPattern } from './roles-sql.ts';
export type { HoldReportKind } from './roles-sql.ts';
