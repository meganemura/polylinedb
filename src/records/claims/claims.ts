// Owns lease commands, inspection, and immutable replay; issue fields and transports retain their own contracts.
import { PolylinedbError, requireFields } from '../store/errors.ts';
import { parseIssueId, parseRequestId, issueSortKey } from '../store/issue-id.ts';
import { issueQueries } from '../store/issue-queries.ts';
import { statements } from '../store/solarsql.generated.ts';
import { claimMutationStatements } from './claims-sql.ts';
import { recordingChanges } from '../store/changes-sql.ts';
import { attemptHandoff, parseHandoff } from './claim-handoff.ts';
import type { ClaimHandoff, HandoffParts } from './claim-handoff.ts';
import type { ClaimMutation, ClaimProof } from './claims-sql.ts';
import type { SqlExecutor, SqlStatement } from '../store/sql.ts';
import { activityKinds, claimState, decideReplay, ownsExpiredLease, runState } from '../../transition/index.ts';
import type { ActivityKind, Actor, ReportedActivity, Run } from '../../transition/index.ts';
import { agentMayAcquire, asActor, rejectAgentWrite } from './agent-gate.ts';
import { issueItemsRead, itemRow, openAsksOf, refuseOpenItems } from '../store/issue-items.ts';
import type { OpenAsk } from '../store/issue-items.ts';
import type { ClaimState } from '../../transition/index.ts';

export type Claim = ClaimProof & { actor: string; agent_label: string | null; revision: number; acquired_at: number; changed_at: number; expires_at: number; released_at: number | null };
export type ClaimReceipt = Omit<Claim, 'released_at'> & ({ outcome: 'released'; released_at: number } | { outcome: 'acquired' | 'renewed'; released_at: null });
export type ClaimRequest = ClaimReceipt & { request_id: string; payload: string; created_at: number };
export type { ClaimState };
/** `run` is what the holder last reported and whether it went quiet. claim_show, show, and claim_list carry it for every lease; a lease that ended keeps the run it ended with. */
export type ClaimInspection = { issue_id: string; store_incarnation: string; observed_at: number; state: ClaimState; lease: Claim | null; run?: Run };
export type ClaimDisplay = { state: 'never_claimed' } | { state: Exclude<ClaimState, 'never_claimed'>; actor: string; agentLabel: string | null; expiresAt: number; releasedAt: number | null };
export function claimDisplay(inspection: ClaimInspection): ClaimDisplay {
  if (inspection.lease === null || inspection.state === 'never_claimed') return { state: 'never_claimed' };
  return { state: inspection.state, actor: inspection.lease.actor, agentLabel: inspection.lease.agent_label, expiresAt: inspection.lease.expires_at, releasedAt: inspection.lease.released_at };
}
export type { ClaimHandoff };
export type ClaimOperation = ClaimMutation | ClaimHandoff | { op: 'claim_show'; issue_id: string }
  | { op: 'claim_list'; tool?: string; project?: string; after?: string; limit: number };
export type ClaimResult = { claim: ClaimInspection } | { claim_receipt: ClaimReceipt } | { claim_receipt: ClaimReceipt; open_blockers: string[]; open_asks?: OpenAsk[]; previous_lease?: Claim | null } | { claim_receipt: ClaimReceipt; previous_lease: Claim | null } | { claims: ClaimInspection[]; next_cursor: string | null } | { released: false; current: ClaimInspection } | { claim_receipt: ClaimReceipt; handoff: HandoffParts };
const idSchema = { type: 'string', pattern: String.raw`^[a-z][a-z0-9]{0,15}-[1-9][0-9]*(\.[1-9][0-9]*){0,7}$` };
const uuidSchema = { type: 'string', pattern: '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' };
const incarnationSchema = { type: 'string', pattern: '^[a-f0-9]{32}$' };
const counterSchema = { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER };
const ttlSchema = { type: 'integer', minimum: 30, maximum: 3600, default: 300 };
const objectSchema = (properties: Record<string, unknown>, required: readonly string[]) => ({ type: 'object', additionalProperties: false, properties, required });
export const claimProofSchema = objectSchema({ issue_id: idSchema, incarnation: incarnationSchema, session_id: uuidSchema, generation: counterSchema }, ['issue_id', 'incarnation', 'session_id', 'generation']);
const mutationProperties = { claim_proof: claimProofSchema, expected_revision: counterSchema, request_id: uuidSchema };
export const claimSchemas = {
  claim_show: objectSchema({ issue_id: idSchema }, ['issue_id']),
  claim_list: objectSchema({ tool: { type: 'string', minLength: 1, maxLength: 256 }, project: { type: 'string', minLength: 1, maxLength: 256 }, after: idSchema, limit: { type: 'integer', minimum: 1, maximum: 100, default: 50 } }, []),
  claim_acquire: objectSchema({ issue_id: idSchema, incarnation: incarnationSchema, session_id: uuidSchema, request_id: uuidSchema, ttl: ttlSchema, agent_label: { type: ['string', 'null'], minLength: 1, maxLength: 64, description: 'Caller metadata, at most 64 UTF-8 bytes. Omitted labels become null.' } }, ['issue_id', 'incarnation', 'session_id', 'request_id']),
  claim_renew: objectSchema({ ...mutationProperties, ttl: ttlSchema }, ['claim_proof', 'expected_revision', 'request_id']),
  claim_report: objectSchema({ claim_proof: claimProofSchema, kind: { enum: activityKinds }, text: { type: 'string', minLength: 1, maxLength: 200, description: 'One line, at most 200 UTF-8 bytes.' }, request_id: uuidSchema }, ['claim_proof', 'kind', 'text', 'request_id']),
  claim_handoff: objectSchema({ ...mutationProperties,
    tip: { type: 'string', pattern: '^[0-9a-f]{7,40}$', description: 'The queue commit SHA, written as a "tip: <sha>" comment.' },
    summary: { type: 'string', minLength: 1, maxLength: 65536, description: 'Optional result comment, at most 65536 UTF-8 bytes.' } }, ['claim_proof', 'expected_revision', 'request_id', 'tip']),
  claim_release: objectSchema({ ...mutationProperties, expired_noop: { const: true, description: 'When the proof names an expired lease, answer released: false and the current claim instead of claim_conflict.' } }, ['claim_proof', 'expected_revision', 'request_id']),
};
const invalid = (message: string): never => { throw new PolylinedbError('invalid_input', message); };
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)) return invalid('Claim input must be a plain object');
  return value as Record<string, unknown>;
}
function identifier(parser: (value: unknown) => string, value: unknown): string {
  try { return parser(value); } catch (error) { return invalid(error instanceof Error ? error.message : 'Invalid identifier'); }
}
export function parseIncarnation(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-f0-9]{32}$/.test(value)) return invalid('incarnation must contain 32 lowercase hexadecimal digits');
  return value;
}
function integer(value: unknown, name: string, minimum: number, maximum = Number.MAX_SAFE_INTEGER): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum || value > maximum) return invalid(`${name} must be an integer from ${minimum} through ${maximum}`);
  return value;
}
function name(value: unknown, label: string, maximum = 256): string {
  if (typeof value !== 'string' || !value.trim() || /\p{Cc}/u.test(value) || new TextEncoder().encode(value).length > maximum) return invalid(`Invalid ${label}`);
  return value;
}
export function parseClaimProof(value: unknown, target?: string): ClaimProof {
  const input = object(value);
  requireFields(input, claimProofSchema.required, claimProofSchema.required, 'claim_proof');
  const issue_id = identifier(parseIssueId, input.issue_id);
  if (target !== undefined && issue_id !== target) return invalid('claim_proof must target the requested issue');
  return { issue_id, incarnation: parseIncarnation(input.incarnation), session_id: identifier(value => parseRequestId(value, 'session_id'), input.session_id), generation: integer(input.generation, 'generation', 1) };
}
export function parseClaimOperation(value: unknown): ClaimOperation {
  const input = object(value);
  const op = input.op;
  if (op !== 'claim_show' && op !== 'claim_list' && op !== 'claim_acquire' && op !== 'claim_renew' && op !== 'claim_report' && op !== 'claim_release' && op !== 'claim_handoff') return invalid('Unknown claim operation');
  const schema = claimSchemas[op]; requireFields(input, ['op', ...Object.keys(schema.properties)], ['op', ...schema.required]);
  if (op === 'claim_list') return { op, limit: input.limit === undefined ? 50 : integer(input.limit, 'limit', 1, 100), ...(input.tool === undefined ? {} : { tool: name(input.tool, 'tool') }), ...(input.project === undefined ? {} : { project: name(input.project, 'project') }), ...(input.after === undefined ? {} : { after: identifier(parseIssueId, input.after) }) };
  if (op === 'claim_show') return { op, issue_id: identifier(parseIssueId, input.issue_id) };
  const request_id = identifier(parseRequestId, input.request_id);
  if (op === 'claim_acquire') return { op, issue_id: identifier(parseIssueId, input.issue_id), incarnation: parseIncarnation(input.incarnation), session_id: identifier(value => parseRequestId(value, 'session_id'), input.session_id), request_id, ttl: input.ttl === undefined ? 300 : integer(input.ttl, 'ttl', 30, 3600), agent_label: input.agent_label === undefined || input.agent_label === null ? null : name(input.agent_label, 'agent_label', 64) };
  const claim_proof = parseClaimProof(input.claim_proof);
  if (op === 'claim_report') return { op, claim_proof, kind: activityKind(input.kind), text: name(input.text, 'text', 200), request_id };
  const expected_revision = integer(input.expected_revision, 'expected_revision', 1);
  if (op === 'claim_handoff') return parseHandoff(input, { claim_proof, expected_revision, request_id }, ['op', ...Object.keys(schema.properties)], ['op', ...schema.required]);
  if (op === 'claim_release') {
    if (input.expired_noop !== undefined && input.expired_noop !== true) return invalid('expired_noop must be true when present');
    return { op, claim_proof, expected_revision, request_id, ...(input.expired_noop === true ? { expired_noop: true } : {}) };
  }
  return { op, claim_proof, expected_revision, request_id, ttl: input.ttl === undefined ? 300 : integer(input.ttl, 'ttl', 30, 3600) };
}
function activityKind(value: unknown): ActivityKind {
  const kind = activityKinds.find(kind => kind === value);
  return kind ?? invalid(`kind must be one of ${activityKinds.join(', ')}`);
}
export function claimRow(row: Record<string, unknown>): Claim {
  try {
    const acquired_at = integer(row.acquired_at, 'acquired_at', 0);
    const changed_at = integer(row.changed_at, 'changed_at', acquired_at);
    const released_at = row.released_at === null ? null : integer(row.released_at, 'released_at', 0);
    if (released_at !== null && released_at !== changed_at) return invalid('released_at must equal changed_at');
    return { ...parseClaimProof({ issue_id: row.issue_id, incarnation: row.incarnation, session_id: row.session_id, generation: row.generation }), actor: name(row.actor, 'actor'), agent_label: row.agent_label === null ? null : name(row.agent_label, 'agent_label', 64), revision: integer(row.revision, 'revision', 1), acquired_at, changed_at, expires_at: integer(row.expires_at, 'expires_at', acquired_at + 1), released_at };
  } catch (error) { throw new PolylinedbError('invalid_store', error instanceof Error ? error.message : 'Invalid stored claim', 500); }
}
export function claimRequestRow(row: Record<string, unknown>): ClaimRequest {
  const claim = claimRow(row);
  const outcome = row.outcome;
  if (outcome !== 'acquired' && outcome !== 'renewed' && outcome !== 'released') throw new PolylinedbError('invalid_store', 'Invalid claim outcome', 500);
  if ((outcome === 'released') !== (claim.released_at !== null) || row.created_at !== claim.changed_at || typeof row.payload !== 'string') throw new PolylinedbError('invalid_store', 'Invalid claim receipt', 500);
  try {
    JSON.parse(row.payload); const request = { ...claim, request_id: parseRequestId(row.request_id), payload: row.payload, created_at: claim.changed_at };
    if (outcome === 'released' && claim.released_at !== null) return { ...request, outcome, released_at: claim.released_at };
    if ((outcome === 'acquired' || outcome === 'renewed') && claim.released_at === null) return { ...request, outcome, released_at: null };
    throw new Error('Invalid released receipt');
  }
  catch { throw new PolylinedbError('invalid_store', 'Invalid claim receipt payload or ID', 500); }
}
function inspection(row: Record<string, unknown>): ClaimInspection {
  const issue_id = identifier(parseIssueId, row.issue_id);
  const store_incarnation = parseIncarnation(row.store_incarnation);
  const observed_at = integer(row.observed_at, 'observed_at', 0);
  const lease = row.generation === null ? null : claimRow(row);
  return { issue_id, store_incarnation, observed_at, state: claimState(lease, store_incarnation, observed_at), lease };
}
// A report is an immutable receipt, so the newest one on the lease is the holder's current line and the store keeps no second copy.
// The read joins it as report_at, report_kind, and report_text.
export function reportedRun(lease: Claim, row: Record<string, unknown>, observed_at: number): Run {
  try {
    const last: ReportedActivity | null = row.report_at === null ? null : { kind: activityKind(row.report_kind), text: name(row.report_text, 'text', 200), at: integer(row.report_at, 'report_at', 0) };
    return runState(lease, last, observed_at);
  } catch (error) { throw new PolylinedbError('invalid_store', error instanceof Error ? error.message : 'Invalid stored report', 500); }
}
function inspectionWithRun(row: Record<string, unknown>): ClaimInspection {
  const current = inspection(row);
  return current.lease === null ? current : { ...current, run: reportedRun(current.lease, row, current.observed_at) };
}
export async function inspectClaim(db: SqlExecutor, issue_id: string): Promise<ClaimInspection> {
  const row = (await db.reads.all(issueQueries.claimShow, { issue_id }))[0];
  if (!row) throw new PolylinedbError('not_found', 'Issue was not found', 404, { id: issue_id });
  return inspectionWithRun(row);
}
function duplicateReceipt(error: unknown): boolean {
  let cause = error; const seen = new Set<unknown>();
  for (let depth = 0; depth < 8 && cause instanceof Error && !seen.has(cause); depth++) {
    seen.add(cause);
    const marker = 'UNIQUE constraint failed: claim_requests.request_id';
    if (['', ': SQLITE_CONSTRAINT', ': SQLITE_CONSTRAINT (extended: SQLITE_CONSTRAINT_UNIQUE)', ': SQLITE_CONSTRAINT (extended: SQLITE_CONSTRAINT_PRIMARYKEY)'].some(suffix => cause instanceof Error && (cause.message === marker + suffix || cause.message === `D1_ERROR: ${marker}${suffix}`))) return true;
    cause = cause.cause;
  }
  return false;
}
function receipt(row: Record<string, unknown>): ClaimReceipt {
  const { request_id: _, payload: __, created_at: ___, ...result } = claimRequestRow(row); return result;
}
// A long job that only renews or reports a claim used to leave last_check
// untouched, so the board called a working agent unseen. The session on the
// claim is the same conversation that registered. A store with no rooms has
// no such session, and a claim from an unregistered session changes nothing.
async function noteClaimPresence(db: SqlExecutor, actor: string, session_id: string, issue_id: string): Promise<void> {
  // The claim already committed. A store that cannot record presence still returns the receipt.
  try {
    // agent_sessions is keyed by project, actor, and session. The issue supplies the project, so the lookup uses that key.
    // A schema listing reads every object in the store. The update itself fails closed when the room tables are absent.
    await db.batch([{
      sql: `UPDATE agent_tags SET last_check=? WHERE id NOT IN (SELECT agent FROM retired_agents) AND (project,name)=(
        SELECT s.project,s.name FROM issues i JOIN agent_sessions s ON s.project=coalesce((SELECT project FROM room_projects WHERE current_name=i.project),i.project)
        WHERE i.id=? AND s.actor=? AND s.session_id=?)`,
      params: [Date.now(), issue_id, actor, session_id],
    }]);
  } catch { return; }
}
function claimSession(operation: ClaimOperation): string | null {
  if (operation.op === 'claim_acquire') return operation.session_id;
  if (operation.op === 'claim_show' || operation.op === 'claim_list') return null;
  return operation.claim_proof.session_id;
}
export async function executeClaimOperation(db: SqlExecutor, operation: ClaimOperation, by: string | Actor): Promise<ClaimResult> {
  const caller = asActor(by);
  const actor = caller.id;
  if (operation.op === 'claim_list') {
    const all = (await db.reads.all(issueQueries.claimList, { tool: operation.tool ?? null, project: operation.project ?? null, after: operation.after === undefined ? '' : issueSortKey(operation.after), limit: operation.limit + 1 })).map(inspectionWithRun);
    const claims = all.slice(0, operation.limit); return { claims, next_cursor: all.length > operation.limit ? claims.at(-1)?.issue_id ?? null : null };
  }
  if (operation.op === 'claim_show') return { claim: await inspectClaim(db, operation.issue_id) };
  name(actor, 'actor');
  if (operation.op === 'claim_handoff') {
    const result = await handoff(db, operation, actor);
    await noteClaimPresence(db, actor, operation.claim_proof.session_id, operation.claim_proof.issue_id);
    return result;
  }
  const payload = JSON.stringify(operation);
  let results;
  const issue_id = operation.op === 'claim_acquire' ? operation.issue_id : operation.claim_proof.issue_id;
  const gate = operation.op === 'claim_acquire' ? agentMayAcquire(caller, 'issues.labels_json') : undefined;
  const observeBlockers = operation.op === 'claim_acquire';
  try { results = await recordingChanges(db, actor).batch([...claimMutationStatements(operation, actor, gate), claimObservation(issue_id), ...(observeBlockers ? [openBlockerRead(issue_id), issueItemsRead(issue_id)] : [])]); }
  catch (error) {
    if (!duplicateReceipt(error)) throw error;
    const row = (await db.reads.all(issueQueries.claimRequest, { request_id: operation.request_id }))[0];
    if (!row) throw new PolylinedbError('storage_error', 'Committed claim receipt is unavailable', 503);
    if (decideReplay(row, actor, payload) === 'request_conflict') throw new PolylinedbError('claim_request_conflict', 'The request ID belongs to a different actor, session, or payload', 409);
    const claim_receipt = receipt(row);
    const session = claimSession(operation);
    if (session) await noteClaimPresence(db, actor, session, issue_id);
    if (!observeBlockers) return { claim_receipt };
    return { claim_receipt, open_blockers: openBlockerIds(await db.reads.all(issueQueries.openBlockers, { issue_id })),
      open_asks: openAsksOf((await db.reads.all(issueQueries.issueItems, { issue_id })).map(itemRow)), previous_lease: await previousLease(db, claim_receipt) };
  }
  const row = results.at(observeBlockers ? -4 : -2)?.rows[0];
  if (row) {
    const claim_receipt = receipt(row);
    const session = claimSession(operation);
    if (session) await noteClaimPresence(db, actor, session, issue_id);
    if (!observeBlockers) return { claim_receipt };
    return { claim_receipt, open_blockers: openBlockerIds(results.at(-2)?.rows ?? []),
      open_asks: openAsksOf((results.at(-1)?.rows ?? []).map(itemRow)), previous_lease: await previousLease(db, claim_receipt) };
  }
  const observed = results.at(observeBlockers ? -3 : -1)?.rows[0];
  if (!observed) throw new PolylinedbError('not_found', 'Issue was not found', 404, { id: issue_id });
  if (operation.op === 'claim_acquire') rejectAgentWrite(caller, 'claim_acquire', issue_id, JSON.parse(String(observed.labels_json)), observed);
  if (operation.op === 'claim_release' && operation.expired_noop === true) {
    const current = inspection(observed);
    if (ownsExpiredLease(current.lease, current.store_incarnation, operation.claim_proof, current.issue_id, actor, current.observed_at)) return { released: false, current };
  }
  throw new PolylinedbError('claim_conflict', 'Read the current claim before deciding on a new mutation', 409, { current: inspection(observed) });
}
// A rejected handoff names the closed issue or the current claim. When only the issue's status or labels moved between
// the read and the write, it tries again, a bounded number of times.
async function handoff(db: SqlExecutor, operation: ClaimHandoff, actor: string): Promise<ClaimResult> {
  const issue_id = operation.claim_proof.issue_id;
  for (let attempt = 0; ; attempt++) {
    const result = await attemptHandoff(db, operation, actor, claimObservation(issue_id), duplicateReceipt);
    if (result.kind !== 'rejected') return { claim_receipt: receipt(result.receipt), handoff: result.parts };
    if (!result.observed) throw new PolylinedbError('not_found', 'Issue was not found', 404, { id: issue_id });
    const current = inspection(result.observed);
    const lease = current.lease; const proof = operation.claim_proof;
    const owned = current.state === 'active' && lease !== null && lease.actor === actor && lease.incarnation === proof.incarnation
      && lease.session_id === proof.session_id && lease.generation === proof.generation && lease.revision === operation.expected_revision;
    if (!owned) throw new PolylinedbError('claim_conflict', 'Read the current claim before deciding on a new mutation', 409, { current });
    if (result.issue.status === 'closed') throw new PolylinedbError('conflict', 'A closed issue cannot be handed off to the landing queue', 409, { issue: result.issue });
    await refuseOpenItems(db, issue_id);
    if (attempt >= 2) throw new PolylinedbError('conflict', 'The issue kept changing during the handoff; read it and try again', 409, { issue: result.issue });
  }
}
// Receipts are immutable, so the receipt just before an acquisition tells whether that acquisition took over a lease
// that expired without a release. A fresh acquisition and its replay read the same answer.
async function previousLease(db: SqlExecutor, acquired: ClaimReceipt): Promise<Claim | null> {
  if (acquired.revision === 1) return null;
  const row = (await db.reads.all(issueQueries.previousLease, { issue_id: acquired.issue_id, incarnation: acquired.incarnation, revision: acquired.revision - 1 }))[0];
  return row ? claimRow(row) : null;
}
function openBlockerIds(rows: readonly Record<string, unknown>[]): string[] {
  return rows.map(row => parseIssueId(row.id));
}
function openBlockerRead(issue_id: string): SqlStatement {
  return { sql: statements.openBlockers.replaceAll(':issue_id', '?'), params: [issue_id] };
}
function claimObservation(issue_id: string): SqlStatement {
  return { sql: `SELECT issues.id AS issue_id, issues.labels_json, identity.incarnation AS store_incarnation, CAST(unixepoch() AS INTEGER) AS observed_at, claim.incarnation, claim.actor,
    claim.session_id, claim.agent_label, claim.generation, claim.revision, claim.acquired_at, claim.changed_at, claim.expires_at, claim.released_at
    FROM issues CROSS JOIN memory_store_identity AS identity LEFT JOIN issue_claims AS claim ON claim.issue_id = issues.id
    WHERE identity.singleton = 1 AND issues.id = ?`, params: [issue_id] };
}
