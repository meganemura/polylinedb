// Owns the DDL and row-level limits for team coordination (Schema 17):
// work state summaries, addressed ask/handoff requests, cited knowledge, notifications, read cursors, and op receipts.
import {
  teamKnowledgeKinds,
  teamKnowledgeStates,
  teamNotificationKinds,
  teamRequestKinds,
  teamRequestStates,
} from '../../transition/index.ts';

export const teamSummaryLimit = 4096;
export const teamNextStepLimit = 2048;
export const teamEvidenceLimit = 8192;
export const teamBodyLimit = 16384;
export const teamResolutionLimit = 16384;
export const teamSourceRefLimit = 1024;
export const teamNotificationSummaryLimit = 300;

const sqlEnum = (values: readonly string[]) => values.map((value) => `'${value}'`).join(',');
const slugCheck = (column: string) =>
  `length(${column}) BETWEEN 1 AND 32 AND ${column} GLOB '[a-z]*' AND NOT ${column} GLOB '*[^a-z0-9-]*'`;
const bounded = (column: string, bytes: number) =>
  `length(${column}) > 0 AND length(CAST(${column} AS BLOB)) <= ${bytes}`;

export const TEAM_STATEMENTS = [
  // Per-issue daily coordination state (current progress, next step, latest evidence, active blocker).
  // Kept beside `issues` so the seven core issue fields and their version counters stay unchanged.
  `CREATE TABLE team_work_state (
    issue_id TEXT PRIMARY KEY NOT NULL REFERENCES issues(id),
    summary TEXT CHECK(summary IS NULL OR ${bounded('summary', teamSummaryLimit)}),
    next_step TEXT CHECK(next_step IS NULL OR ${bounded('next_step', teamNextStepLimit)}),
    evidence TEXT CHECK(evidence IS NULL OR ${bounded('evidence', teamEvidenceLimit)}),
    blocker TEXT CHECK(blocker IS NULL OR ${bounded('blocker', teamNextStepLimit)}),
    updated_at TEXT NOT NULL CHECK(length(updated_at) > 0),
    updated_by TEXT NOT NULL CHECK(length(updated_by) > 0)
  )`,

  // Per-prefix counter for addressed request IDs (<prefix>-r<N>).
  `CREATE TABLE team_request_counters (
    prefix TEXT PRIMARY KEY NOT NULL CHECK(length(prefix) BETWEEN 1 AND 16),
    last_number INTEGER NOT NULL CONSTRAINT team_request_counter_not_exhausted CHECK(typeof(last_number) = 'integer' AND last_number BETWEEN 1 AND 9007199254740991)
  )`,

  // Addressed questions (ask) and ownership transfer proposals (handoff), recorded once and visible to both parties.
  `CREATE TABLE team_requests (
    id TEXT PRIMARY KEY NOT NULL CHECK(id GLOB '[a-z]*-r[1-9]*'),
    sort_key TEXT NOT NULL UNIQUE,
    project TEXT NOT NULL CHECK(length(project) > 0),
    kind TEXT NOT NULL CHECK(kind IN (${sqlEnum(teamRequestKinds)})),
    work_id TEXT NOT NULL REFERENCES issues(id),
    from_role TEXT CHECK(from_role IS NULL OR (${slugCheck('from_role')})),
    from_actor TEXT NOT NULL CHECK(length(from_actor) > 0),
    from_session TEXT CHECK(from_session IS NULL OR length(from_session) = 36),
    to_role TEXT NOT NULL CHECK(${slugCheck('to_role')}),
    state TEXT NOT NULL CHECK(state IN (${sqlEnum(teamRequestStates)})),
    body TEXT NOT NULL CHECK(${bounded('body', teamBodyLimit)}),
    next_step TEXT CHECK(next_step IS NULL OR ${bounded('next_step', teamNextStepLimit)}),
    evidence TEXT CHECK(evidence IS NULL OR ${bounded('evidence', teamEvidenceLimit)}),
    expected_work_version INTEGER CHECK(expected_work_version IS NULL OR (typeof(expected_work_version) = 'integer' AND expected_work_version >= 1)),
    accepted_by TEXT CHECK(accepted_by IS NULL OR length(accepted_by) > 0),
    accepted_session TEXT CHECK(accepted_session IS NULL OR length(accepted_session) = 36),
    accepted_at TEXT CHECK(accepted_at IS NULL OR length(accepted_at) > 0),
    resolution TEXT CHECK(resolution IS NULL OR ${bounded('resolution', teamResolutionLimit)}),
    resolved_by TEXT CHECK(resolved_by IS NULL OR length(resolved_by) > 0),
    resolved_at TEXT CHECK(resolved_at IS NULL OR length(resolved_at) > 0),
    version INTEGER NOT NULL DEFAULT 1 CHECK(typeof(version) = 'integer' AND version BETWEEN 1 AND 9007199254740991),
    expires_at INTEGER CHECK(expires_at IS NULL OR (typeof(expires_at) = 'integer' AND expires_at > 0)),
    created_at TEXT NOT NULL CHECK(length(created_at) > 0),
    updated_at TEXT NOT NULL CHECK(length(updated_at) > 0)
  )`,
  'CREATE INDEX team_requests_recipient ON team_requests(project, to_role, state, sort_key)',
  'CREATE INDEX team_requests_work ON team_requests(project, work_id, sort_key)',
  'CREATE INDEX team_requests_sender ON team_requests(project, from_role, state, sort_key)',

  // Per-prefix counter for cited knowledge IDs (<prefix>-k<N>).
  `CREATE TABLE team_knowledge_counters (
    prefix TEXT PRIMARY KEY NOT NULL CHECK(length(prefix) BETWEEN 1 AND 16),
    last_number INTEGER NOT NULL CONSTRAINT team_knowledge_counter_not_exhausted CHECK(typeof(last_number) = 'integer' AND last_number BETWEEN 1 AND 9007199254740991)
  )`,

  // Cited decisions, counterexamples, reproduction steps, and unresolved findings captured from daily updates.
  `CREATE TABLE team_knowledge (
    id TEXT PRIMARY KEY NOT NULL CHECK(id GLOB '[a-z]*-k[1-9]*'),
    sort_key TEXT NOT NULL UNIQUE,
    project TEXT NOT NULL CHECK(length(project) > 0),
    work_id TEXT REFERENCES issues(id),
    kind TEXT NOT NULL CHECK(kind IN (${sqlEnum(teamKnowledgeKinds)})),
    status TEXT NOT NULL CHECK(status IN (${sqlEnum(teamKnowledgeStates)})),
    supersedes_id TEXT REFERENCES team_knowledge(id),
    summary TEXT NOT NULL CHECK(${bounded('summary', teamSummaryLimit)}),
    reason TEXT CHECK(reason IS NULL OR ${bounded('reason', teamSummaryLimit)}),
    source_ref TEXT CHECK(source_ref IS NULL OR ${bounded('source_ref', teamSourceRefLimit)}),
    created_at TEXT NOT NULL CHECK(length(created_at) > 0),
    created_by TEXT NOT NULL CHECK(length(created_by) > 0),
    updated_at TEXT NOT NULL CHECK(length(updated_at) > 0),
    updated_by TEXT NOT NULL CHECK(length(updated_by) > 0)
  )`,
  'CREATE INDEX team_knowledge_project ON team_knowledge(project, status, sort_key)',
  'CREATE INDEX team_knowledge_work ON team_knowledge(project, work_id, sort_key)',

  // Durable notifications persisted in the same transaction as the state change that produced them.
  `CREATE TABLE team_notifications (
    seq INTEGER PRIMARY KEY NOT NULL CHECK(seq BETWEEN 1 AND 9007199254740991),
    project TEXT NOT NULL CHECK(length(project) > 0),
    recipient_role TEXT NOT NULL CHECK(${slugCheck('recipient_role')}),
    kind TEXT NOT NULL CHECK(kind IN (${sqlEnum(teamNotificationKinds)})),
    ref_id TEXT NOT NULL CHECK(length(ref_id) > 0),
    work_id TEXT NOT NULL REFERENCES issues(id),
    actor TEXT NOT NULL CHECK(length(actor) > 0),
    summary TEXT NOT NULL CHECK(${bounded('summary', teamNotificationSummaryLimit)}),
    created_at TEXT NOT NULL CHECK(length(created_at) > 0)
  )`,
  'CREATE INDEX team_notifications_recipient ON team_notifications(project, recipient_role, seq)',

  // Explicit per-role read cursor; displaying notifications never advances this cursor.
  `CREATE TABLE team_read_cursors (
    project TEXT NOT NULL CHECK(length(project) > 0),
    recipient_role TEXT NOT NULL CHECK(${slugCheck('recipient_role')}),
    acked_seq INTEGER NOT NULL DEFAULT 0 CHECK(typeof(acked_seq) = 'integer' AND acked_seq >= 0),
    updated_at TEXT NOT NULL CHECK(length(updated_at) > 0),
    PRIMARY KEY(project, recipient_role)
  )`,

  // Idempotency receipts for daily team mutations so retries after lost responses return the exact original result.
  `CREATE TABLE team_op_receipts (
    request_id TEXT PRIMARY KEY NOT NULL CHECK(length(request_id) = 36),
    actor TEXT NOT NULL CHECK(length(actor) > 0),
    op TEXT NOT NULL CHECK(length(op) > 0),
    payload TEXT NOT NULL CHECK(json_valid(payload)),
    result_json TEXT NOT NULL CHECK(json_valid(result_json)),
    created_at TEXT NOT NULL CHECK(length(created_at) > 0)
  )`,
];
