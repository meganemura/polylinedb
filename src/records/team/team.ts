// Owns the six daily team coordination operations (team_context, team_start, team_update, team_ask, team_handoff, team_done)
// shared identically across local SQLite and cloud D1. Reuses existing roles, issues, claims, and memories.
// Roles never grant privileges. Every write batch starts with guards that repeat what the operation read, and ends with its receipt,
// so a change between the read and the write, or a retry after a lost response, cannot apply half an operation or apply it twice.
import { PolylinedbError } from '../store/errors.ts';
import type { SqlExecutor, SqlStatement } from '../store/sql.ts';
import { parseIssueId, parsePrefix, parseRequestId } from '../store/issue-id.ts';
import { issueRow } from '../store/issue-record.ts';
import { recordingChanges } from '../store/changes-sql.ts';
import { claimRow, parseClaimOperation } from '../claims/claims.ts';
import { activeBlockerExists } from '../store/active-blocker.ts';
import { openItemExists, refuseOpenItems } from '../store/issue-items.ts';
import { liveResourceExists, liveResourceNames, liveResourceSummary } from '../resources/resources-sql.ts';
import { executeRoleOperation } from '../roles/roles.ts';
import {
  claimState,
  classifyTeamTarget,
  decideReplay,
  decideRequestTransition,
  effectiveRequestState,
  readyLabel,
  teamKnowledgeKinds,
  teamKnowledgeStates,
  teamNotificationKinds,
  teamRequestKinds,
  teamRequestStates,
} from '../../transition/index.ts';
import type {
  Actor,
  ObservedTeamRequest,
  RequestAction,
  TeamKnowledgeKind,
  TeamKnowledgeState,
  TeamNotificationKind,
  TeamRequestKind,
  TeamRequestState,
} from '../../transition/index.ts';
import {
  teamBodyLimit,
  teamEvidenceLimit,
  teamNextStepLimit,
  teamNotificationSummaryLimit,
  teamResolutionLimit,
  teamSourceRefLimit,
  teamSummaryLimit,
} from './team-sql.ts';
import { markUnreadable, type Marked, type Unreadable } from './unreadable.ts';
export type { Marked, Unreadable } from './unreadable.ts';

const slugPattern = /^[a-z][a-z0-9-]{0,31}$/;
const requestIdPattern = /^[a-z][a-z0-9]{0,15}-r[1-9][0-9]*$/;
const knowledgeIdPattern = /^[a-z][a-z0-9]{0,15}-k[1-9][0-9]*$/;
// Longer than the 300 seconds of claim_acquire, because these callers do not renew: a lease that ends in the middle of ordinary work
// lets a second agent start the same work. A replacement for an agent that stopped waits at most this long.
const defaultTtlSeconds = 1800;
const maxTtlSeconds = 3600;
const minTtlSeconds = 30;
const defaultContextMaxBytes = 32768;
const minContextMaxBytes = 2048;
const maxContextMaxBytes = 65536;
const defaultNotificationLimit = 5;

export type TeamWorkState = {
  issue_id: string;
  summary: string | null;
  next_step: string | null;
  evidence: string | null;
  blocker: string | null;
  updated_at: string;
  updated_by: string;
};

export type TeamRequestCounter = { prefix: string; last_number: number };
export type TeamKnowledgeCounter = { prefix: string; last_number: number };

export type TeamRequest = {
  id: string;
  project: string;
  kind: TeamRequestKind;
  work_id: string;
  from_role: string | null;
  from_actor: string;
  from_session: string | null;
  to_role: string;
  state: TeamRequestState;
  body: string;
  next_step: string | null;
  evidence: string | null;
  expected_work_version: number | null;
  accepted_by: string | null;
  accepted_session: string | null;
  accepted_at: string | null;
  resolution: string | null;
  resolved_by: string | null;
  resolved_at: string | null;
  version: number;
  expires_at: number | null;
  created_at: string;
  updated_at: string;
};

export type TeamKnowledge = {
  id: string;
  project: string;
  work_id: string | null;
  kind: TeamKnowledgeKind;
  status: TeamKnowledgeState;
  supersedes_id: string | null;
  summary: string;
  reason: string | null;
  source_ref: string | null;
  created_at: string;
  created_by: string;
  updated_at: string;
  updated_by: string;
};

export type TeamNotification = {
  seq: number;
  project: string;
  recipient_role: string;
  kind: TeamNotificationKind;
  ref_id: string;
  work_id: string;
  actor: string;
  summary: string;
  created_at: string;
};

export type TeamReadCursor = {
  project: string;
  recipient_role: string;
  acked_seq: number;
  updated_at: string;
};

export type TeamOpReceipt = {
  request_id: string;
  actor: string;
  op: string;
  payload: string;
  result_json: string;
  created_at: string;
};

export type NotificationDigest = {
  role: string | null;
  acked_seq: number;
  latest_seq: number;
  unread_count: number;
  items: TeamNotification[];
};

export type KnowledgeInput = {
  kind: TeamKnowledgeKind;
  summary: string;
  reason?: string;
  source_ref?: string;
  supersedes_id?: string;
};

export type TeamContextOp = {
  op: 'team_context';
  project: string;
  role?: string;
  max_bytes?: number;
  since_seq?: number;
  after?: string;
};

export type TeamStartOp = {
  op: 'team_start';
  project: string;
  target: string;
  role?: string;
  session_id: string;
  agent_label?: string;
  ttl?: number;
  replace?: boolean;
  reason?: string;
  ack_seq?: number;
  request_id: string;
};

export type TeamUpdateOp = {
  op: 'team_update';
  project: string;
  work_id: string;
  role?: string;
  session_id: string;
  note?: string;
  next_step?: string;
  evidence?: string;
  blocker?: string;
  clear_blocker?: boolean;
  knowledge?: KnowledgeInput;
  retract_knowledge_id?: string;
  retract_reason?: string;
  prefix?: string;
  ack_seq?: number;
  request_id: string;
};

export type TeamAskOp = {
  op: 'team_ask';
  project: string;
  to_role: string;
  work_id: string;
  body: string;
  from_role?: string;
  session_id?: string;
  prefix?: string;
  expires_in?: number;
  ack_seq?: number;
  request_id: string;
};

export type TeamHandoffOp = {
  op: 'team_handoff';
  project: string;
  work_id: string;
  to_role: string;
  next_step: string;
  summary?: string;
  evidence?: string;
  from_role?: string;
  session_id: string;
  prefix?: string;
  expires_in?: number;
  ack_seq?: number;
  request_id: string;
};

export type TeamDoneOutcome = 'done' | 'decline' | 'cancel' | 'return';

export type TeamDoneOp = {
  op: 'team_done';
  project: string;
  target: string;
  role?: string;
  session_id: string;
  result?: string;
  evidence?: string;
  outcome?: TeamDoneOutcome;
  reason?: string;
  knowledge?: KnowledgeInput;
  prefix?: string;
  ack_seq?: number;
  request_id: string;
};

export type TeamOperation =
  | TeamContextOp
  | TeamStartOp
  | TeamUpdateOp
  | TeamAskOp
  | TeamHandoffOp
  | TeamDoneOp;

export type TeamContextBody = {
  project: string;
  observed_at: number;
  incarnation: string;
  role: {
    slug: string;
    title: string;
    charter: string;
    reports_to: string | null;
    holder: { actor: string; agent_label: string | null; session_id: string; started_at: string } | null;
  } | null;
  goals: { id: string; title: string; status: string }[];
  team: {
    slug: string;
    title: string;
    holder_actor: string | null;
    holder_label: string | null;
    holder_session: string | null;
    report_kind: string | null;
    report_text: string | null;
    waiting_on: string | null;
    active_work: number;
  }[];
  work: {
    id: string;
    title: string;
    status: string;
    labels: string[];
    claim_state: string;
    holder_actor: string | null;
    holder_session: string | null;
    summary: string | null;
    next_step: string | null;
    evidence: string | null;
    blocker: string | null;
    updated_at: string;
    unreadable?: Unreadable;
  }[];
  requests: {
    incoming: Marked<TeamRequest>[];
    outgoing: Marked<TeamRequest>[];
  };
  knowledge: Marked<TeamKnowledge>[];
  notifications: NotificationDigest;
  next: { kind: 'request' | 'work'; id: string; reason: string; title: string }[];
  cursor: { latest_seq: number; next_after: string | null };
  omitted: { work: number; requests: number; knowledge: number; notifications: number };
};

export type TeamContextResult = {
  team_context: TeamContextBody;
};

export type TeamStartResult = {
  started: 'work' | 'request' | 'role';
  target: string;
  work?: { id: string; status: string; labels: string[]; claim_generation: number; expires_at: number };
  request?: Marked<TeamRequest>;
  role_hold?: { slug: string; hold_id: string; session_id: string };
  notifications: NotificationDigest;
};

export type TeamUpdateResult = {
  work_id: string;
  work_state: Marked<TeamWorkState>;
  knowledge?: Marked<TeamKnowledge>;
  retracted?: TeamKnowledge;
  notifications: NotificationDigest;
};

export type TeamAskResult = {
  request: Marked<TeamRequest>;
  notifications: NotificationDigest;
};

export type TeamHandoffResult = {
  request: Marked<TeamRequest>;
  work_state: Marked<TeamWorkState>;
  notifications: NotificationDigest;
};

export type TeamDoneResult = {
  completed: 'work' | 'request';
  target: string;
  work?: { id: string; status: string; released: boolean };
  request?: Marked<TeamRequest>;
  knowledge?: Marked<TeamKnowledge>;
  notifications: NotificationDigest;
};

export type TeamResult =
  | TeamContextResult
  | TeamStartResult
  | TeamUpdateResult
  | TeamAskResult
  | TeamHandoffResult
  | TeamDoneResult;

const utf8Bytes = (value: string): number => new TextEncoder().encode(value).byteLength;
const firstLine = (value: string): string => {
  const line = value.split('\n', 1)[0]?.trim() ?? '';
  return line.length <= 120 ? line : `${line.slice(0, 117)}...`;
};
const truncateBytes = (value: string, maxBytes: number): string => {
  if (utf8Bytes(value) <= maxBytes) return value;
  let cut = value.slice(0, Math.max(1, maxBytes - 3));
  while (cut.length > 1 && utf8Bytes(`${cut}...`) > maxBytes) cut = cut.slice(0, -1);
  return `${cut}...`;
};
const paddedSortKey = (prefix: string, kind: 'r' | 'k', num: number): string =>
  `${prefix}-${kind}${String(num).padStart(16, '0')}`;
const parseText = (value: unknown, field: string, maxBytes: number): string => {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new PolylinedbError('invalid_input', `${field} must be a non-empty string`, 400, { field });
  }
  const trimmed = value.trim();
  if (utf8Bytes(trimmed) > maxBytes) {
    throw new PolylinedbError('invalid_input', `${field} exceeds ${maxBytes} bytes`, 400, { field });
  }
  return trimmed;
};
const parseOptionalText = (value: unknown, field: string, maxBytes: number): string | undefined =>
  value === undefined ? undefined : parseText(value, field, maxBytes);
const parseSlug = (value: unknown, field: string): string => {
  if (typeof value !== 'string' || !slugPattern.test(value)) {
    throw new PolylinedbError('invalid_input', `${field} must be a lowercase role slug`, 400, { field });
  }
  return value;
};
const parseOptionalSlug = (value: unknown, field: string): string | undefined =>
  value === undefined ? undefined : parseSlug(value, field);
const parseProjectName = (value: unknown): string => {
  if (typeof value !== 'string' || value.length === 0 || utf8Bytes(value) > 256 || /[\x00-\x1f\x7f]/.test(value)) {
    throw new PolylinedbError('invalid_input', 'project must be a valid project name', 400, { field: 'project' });
  }
  return value;
};
const parseIntRange = (value: unknown, field: string, min: number, max: number): number => {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw new PolylinedbError('invalid_input', `${field} must be an integer between ${min} and ${max}`, 400, { field });
  }
  return value;
};
const parseKnowledgeInput = (value: unknown): KnowledgeInput => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new PolylinedbError('invalid_input', 'knowledge must be an object', 400, { field: 'knowledge' });
  }
  const raw = value as Record<string, unknown>;
  const kind = raw.kind;
  if (typeof kind !== 'string' || !(teamKnowledgeKinds as readonly string[]).includes(kind)) {
    throw new PolylinedbError('invalid_input', `knowledge.kind must be one of ${teamKnowledgeKinds.join(', ')}`, 400, { field: 'knowledge.kind' });
  }
  const summary = parseText(raw.summary, 'knowledge.summary', teamSummaryLimit);
  const reason = parseOptionalText(raw.reason, 'knowledge.reason', teamSummaryLimit);
  const source_ref = parseOptionalText(raw.source_ref, 'knowledge.source_ref', teamSourceRefLimit);
  const supersedes_id = raw.supersedes_id === undefined ? undefined : (() => {
    if (typeof raw.supersedes_id !== 'string' || !knowledgeIdPattern.test(raw.supersedes_id)) {
      throw new PolylinedbError('invalid_input', 'knowledge.supersedes_id must be a knowledge ID', 400, { field: 'knowledge.supersedes_id' });
    }
    return raw.supersedes_id;
  })();
  return {
    kind: kind as TeamKnowledgeKind,
    summary,
    ...(reason !== undefined ? { reason } : {}),
    ...(source_ref !== undefined ? { source_ref } : {}),
    ...(supersedes_id !== undefined ? { supersedes_id } : {}),
  };
};

function requireColumns(row: Record<string, unknown>, columns: readonly string[]): void {
  for (const col of columns) {
    if (!Object.hasOwn(row, col) || row[col] === undefined) {
      throw new PolylinedbError('storage_error', `Missing column ${col}`, 500);
    }
  }
}

const canonicalClaimPayload = (raw: unknown): string => JSON.stringify(parseClaimOperation(raw));

// Row decoders shared with persistence/snapshot.
export function teamWorkStateRow(row: Record<string, unknown>): TeamWorkState {
  requireColumns(row, ['issue_id', 'updated_at', 'updated_by']);
  return {
    issue_id: String(row.issue_id),
    summary: row.summary === null || row.summary === undefined ? null : String(row.summary),
    next_step: row.next_step === null || row.next_step === undefined ? null : String(row.next_step),
    evidence: row.evidence === null || row.evidence === undefined ? null : String(row.evidence),
    blocker: row.blocker === null || row.blocker === undefined ? null : String(row.blocker),
    updated_at: String(row.updated_at),
    updated_by: String(row.updated_by),
  };
}

export function teamRequestRow(row: Record<string, unknown>): TeamRequest {
  requireColumns(row, ['id', 'project', 'kind', 'work_id', 'from_actor', 'to_role', 'state', 'body', 'version', 'created_at', 'updated_at']);
  return {
    id: String(row.id),
    project: String(row.project),
    kind: String(row.kind) as TeamRequestKind,
    work_id: String(row.work_id),
    from_role: row.from_role === null || row.from_role === undefined ? null : String(row.from_role),
    from_actor: String(row.from_actor),
    from_session: row.from_session === null || row.from_session === undefined ? null : String(row.from_session),
    to_role: String(row.to_role),
    state: String(row.state) as TeamRequestState,
    body: String(row.body),
    next_step: row.next_step === null || row.next_step === undefined ? null : String(row.next_step),
    evidence: row.evidence === null || row.evidence === undefined ? null : String(row.evidence),
    expected_work_version: row.expected_work_version === null || row.expected_work_version === undefined ? null : Number(row.expected_work_version),
    accepted_by: row.accepted_by === null || row.accepted_by === undefined ? null : String(row.accepted_by),
    accepted_session: row.accepted_session === null || row.accepted_session === undefined ? null : String(row.accepted_session),
    accepted_at: row.accepted_at === null || row.accepted_at === undefined ? null : String(row.accepted_at),
    resolution: row.resolution === null || row.resolution === undefined ? null : String(row.resolution),
    resolved_by: row.resolved_by === null || row.resolved_by === undefined ? null : String(row.resolved_by),
    resolved_at: row.resolved_at === null || row.resolved_at === undefined ? null : String(row.resolved_at),
    version: Number(row.version),
    expires_at: row.expires_at === null || row.expires_at === undefined ? null : Number(row.expires_at),
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
  };
}

export function teamKnowledgeRow(row: Record<string, unknown>): TeamKnowledge {
  requireColumns(row, ['id', 'project', 'kind', 'status', 'summary', 'created_at', 'created_by', 'updated_at', 'updated_by']);
  return {
    id: String(row.id),
    project: String(row.project),
    work_id: row.work_id === null || row.work_id === undefined ? null : String(row.work_id),
    kind: String(row.kind) as TeamKnowledgeKind,
    status: String(row.status) as TeamKnowledgeState,
    supersedes_id: row.supersedes_id === null || row.supersedes_id === undefined ? null : String(row.supersedes_id),
    summary: String(row.summary),
    reason: row.reason === null || row.reason === undefined ? null : String(row.reason),
    source_ref: row.source_ref === null || row.source_ref === undefined ? null : String(row.source_ref),
    created_at: String(row.created_at),
    created_by: String(row.created_by),
    updated_at: String(row.updated_at),
    updated_by: String(row.updated_by),
  };
}

export function teamNotificationRow(row: Record<string, unknown>): TeamNotification {
  requireColumns(row, ['seq', 'project', 'recipient_role', 'kind', 'ref_id', 'work_id', 'actor', 'summary', 'created_at']);
  return {
    seq: Number(row.seq),
    project: String(row.project),
    recipient_role: String(row.recipient_role),
    kind: String(row.kind) as TeamNotificationKind,
    ref_id: String(row.ref_id),
    work_id: String(row.work_id),
    actor: String(row.actor),
    summary: String(row.summary),
    created_at: String(row.created_at),
  };
}

export function teamReadCursorRow(row: Record<string, unknown>): TeamReadCursor {
  requireColumns(row, ['project', 'recipient_role', 'acked_seq', 'updated_at']);
  return {
    project: String(row.project),
    recipient_role: String(row.recipient_role),
    acked_seq: Number(row.acked_seq),
    updated_at: String(row.updated_at),
  };
}

export function teamOpReceiptRow(row: Record<string, unknown>): TeamOpReceipt {
  requireColumns(row, ['request_id', 'actor', 'op', 'payload', 'result_json', 'created_at']);
  return {
    request_id: String(row.request_id),
    actor: String(row.actor),
    op: String(row.op),
    payload: String(row.payload),
    result_json: String(row.result_json),
    created_at: String(row.created_at),
  };
}

export function teamRequestSortKey(id: string): string {
  const split = id.lastIndexOf('-r');
  if (split < 1) throw new PolylinedbError('invalid_input', 'Invalid request ID', 400, { id });
  const prefix = id.slice(0, split);
  const num = Number(id.slice(split + 2));
  if (!Number.isSafeInteger(num) || num < 1) throw new PolylinedbError('invalid_input', 'Invalid request ID', 400, { id });
  return paddedSortKey(prefix, 'r', num);
}

export function teamKnowledgeSortKey(id: string): string {
  const split = id.lastIndexOf('-k');
  if (split < 1) throw new PolylinedbError('invalid_input', 'Invalid knowledge ID', 400, { id });
  const prefix = id.slice(0, split);
  const num = Number(id.slice(split + 2));
  if (!Number.isSafeInteger(num) || num < 1) throw new PolylinedbError('invalid_input', 'Invalid knowledge ID', 400, { id });
  return paddedSortKey(prefix, 'k', num);
}

const knowledgeSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['kind', 'summary'],
  properties: {
    kind: { type: 'string', enum: [...teamKnowledgeKinds] },
    summary: { type: 'string', minLength: 1, maxLength: teamSummaryLimit },
    reason: { type: 'string', minLength: 1, maxLength: teamSummaryLimit },
    source_ref: { type: 'string', minLength: 1, maxLength: teamSourceRefLimit },
    supersedes_id: { type: 'string', pattern: knowledgeIdPattern.source },
  },
};

export const teamSchemas = {
  team_context: {
    type: 'object',
    additionalProperties: false,
    required: ['project'],
    properties: {
      project: { type: 'string', minLength: 1, maxLength: 256 },
      role: { type: 'string', pattern: slugPattern.source },
      max_bytes: { type: 'integer', minimum: minContextMaxBytes, maximum: maxContextMaxBytes, default: defaultContextMaxBytes },
      since_seq: { type: 'integer', minimum: 0 },
      after: { type: 'string', minLength: 1, maxLength: 64 },
    },
  },
  team_start: {
    type: 'object',
    additionalProperties: false,
    required: ['project', 'target', 'session_id', 'request_id'],
    properties: {
      project: { type: 'string', minLength: 1, maxLength: 256 },
      target: { type: 'string', minLength: 1, maxLength: 64 },
      role: { type: 'string', pattern: slugPattern.source },
      session_id: { type: 'string', format: 'uuid' },
      agent_label: { type: 'string', minLength: 1, maxLength: 64 },
      ttl: { type: 'integer', minimum: minTtlSeconds, maximum: maxTtlSeconds, default: defaultTtlSeconds },
      replace: { type: 'boolean' },
      reason: { type: 'string', minLength: 1, maxLength: 1024 },
      ack_seq: { type: 'integer', minimum: 0 },
      request_id: { type: 'string', format: 'uuid' },
    },
  },
  team_update: {
    type: 'object',
    additionalProperties: false,
    required: ['project', 'work_id', 'session_id', 'request_id'],
    properties: {
      project: { type: 'string', minLength: 1, maxLength: 256 },
      work_id: { type: 'string', minLength: 1, maxLength: 64 },
      role: { type: 'string', pattern: slugPattern.source },
      session_id: { type: 'string', format: 'uuid' },
      note: { type: 'string', minLength: 1, maxLength: teamBodyLimit },
      next_step: { type: 'string', minLength: 1, maxLength: teamNextStepLimit },
      evidence: { type: 'string', minLength: 1, maxLength: teamEvidenceLimit },
      blocker: { type: 'string', minLength: 1, maxLength: teamNextStepLimit },
      clear_blocker: { type: 'boolean' },
      knowledge: knowledgeSchema,
      retract_knowledge_id: { type: 'string', pattern: knowledgeIdPattern.source },
      retract_reason: { type: 'string', minLength: 1, maxLength: teamSummaryLimit },
      prefix: { type: 'string', minLength: 1, maxLength: 16 },
      ack_seq: { type: 'integer', minimum: 0 },
      request_id: { type: 'string', format: 'uuid' },
    },
  },
  team_ask: {
    type: 'object',
    additionalProperties: false,
    required: ['project', 'to_role', 'work_id', 'body', 'request_id'],
    properties: {
      project: { type: 'string', minLength: 1, maxLength: 256 },
      to_role: { type: 'string', pattern: slugPattern.source },
      work_id: { type: 'string', minLength: 1, maxLength: 64 },
      body: { type: 'string', minLength: 1, maxLength: teamBodyLimit },
      from_role: { type: 'string', pattern: slugPattern.source },
      session_id: { type: 'string', format: 'uuid' },
      prefix: { type: 'string', minLength: 1, maxLength: 16 },
      expires_in: { type: 'integer', minimum: 60, maximum: 2592000 },
      ack_seq: { type: 'integer', minimum: 0 },
      request_id: { type: 'string', format: 'uuid' },
    },
  },
  team_handoff: {
    type: 'object',
    additionalProperties: false,
    required: ['project', 'work_id', 'to_role', 'next_step', 'session_id', 'request_id'],
    properties: {
      project: { type: 'string', minLength: 1, maxLength: 256 },
      work_id: { type: 'string', minLength: 1, maxLength: 64 },
      to_role: { type: 'string', pattern: slugPattern.source },
      next_step: { type: 'string', minLength: 1, maxLength: teamNextStepLimit },
      summary: { type: 'string', minLength: 1, maxLength: teamBodyLimit },
      evidence: { type: 'string', minLength: 1, maxLength: teamEvidenceLimit },
      from_role: { type: 'string', pattern: slugPattern.source },
      session_id: { type: 'string', format: 'uuid' },
      prefix: { type: 'string', minLength: 1, maxLength: 16 },
      expires_in: { type: 'integer', minimum: 60, maximum: 2592000 },
      ack_seq: { type: 'integer', minimum: 0 },
      request_id: { type: 'string', format: 'uuid' },
    },
  },
  team_done: {
    type: 'object',
    additionalProperties: false,
    required: ['project', 'target', 'session_id', 'request_id'],
    properties: {
      project: { type: 'string', minLength: 1, maxLength: 256 },
      target: { type: 'string', minLength: 1, maxLength: 64 },
      role: { type: 'string', pattern: slugPattern.source },
      session_id: { type: 'string', format: 'uuid' },
      result: { type: 'string', minLength: 1, maxLength: teamResolutionLimit },
      evidence: { type: 'string', minLength: 1, maxLength: teamEvidenceLimit },
      outcome: { type: 'string', enum: ['done', 'decline', 'cancel', 'return'], default: 'done' },
      reason: { type: 'string', minLength: 1, maxLength: teamResolutionLimit },
      knowledge: knowledgeSchema,
      prefix: { type: 'string', minLength: 1, maxLength: 16 },
      ack_seq: { type: 'integer', minimum: 0 },
      request_id: { type: 'string', format: 'uuid' },
    },
  },
} as const;

function rejectUnknownKeys(raw: Record<string, unknown>, allowed: readonly string[]): void {
  for (const key of Object.keys(raw)) {
    if (key !== 'op' && !allowed.includes(key)) {
      throw new PolylinedbError('invalid_input', `Unknown field: ${key}`, 400, { field: key });
    }
  }
}

export function parseTeamOperation(value: unknown): TeamOperation {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new PolylinedbError('invalid_input', 'Expected an operation object', 400);
  }
  const raw = value as Record<string, unknown>;
  const op = raw.op;
  switch (op) {
    case 'team_context': {
      rejectUnknownKeys(raw, Object.keys(teamSchemas.team_context.properties));
      const project = parseProjectName(raw.project);
      const role = parseOptionalSlug(raw.role, 'role');
      const max_bytes = raw.max_bytes === undefined ? undefined : parseIntRange(raw.max_bytes, 'max_bytes', minContextMaxBytes, maxContextMaxBytes);
      const since_seq = raw.since_seq === undefined ? undefined : parseIntRange(raw.since_seq, 'since_seq', 0, Number.MAX_SAFE_INTEGER);
      const after = parseOptionalText(raw.after, 'after', 64);
      return {
        op: 'team_context',
        project,
        ...(role !== undefined ? { role } : {}),
        ...(max_bytes !== undefined ? { max_bytes } : {}),
        ...(since_seq !== undefined ? { since_seq } : {}),
        ...(after !== undefined ? { after } : {}),
      };
    }
    case 'team_start': {
      rejectUnknownKeys(raw, Object.keys(teamSchemas.team_start.properties));
      const project = parseProjectName(raw.project);
      const target = parseText(raw.target, 'target', 64);
      if (classifyTeamTarget(target) === 'invalid') {
        throw new PolylinedbError('invalid_input', `Invalid target identifier: ${target}`, 400, { field: 'target' });
      }
      const role = parseOptionalSlug(raw.role, 'role');
      const session_id = parseRequestId(raw.session_id);
      const agent_label = parseOptionalText(raw.agent_label, 'agent_label', 64);
      const ttl = raw.ttl === undefined ? undefined : parseIntRange(raw.ttl, 'ttl', minTtlSeconds, maxTtlSeconds);
      const replace = raw.replace === undefined ? undefined : (typeof raw.replace === 'boolean' ? raw.replace : (() => { throw new PolylinedbError('invalid_input', 'replace must be a boolean', 400, { field: 'replace' }); })());
      const reason = parseOptionalText(raw.reason, 'reason', 1024);
      const ack_seq = raw.ack_seq === undefined ? undefined : parseIntRange(raw.ack_seq, 'ack_seq', 0, Number.MAX_SAFE_INTEGER);
      const request_id = parseRequestId(raw.request_id);
      return {
        op: 'team_start',
        project,
        target,
        session_id,
        request_id,
        ...(role !== undefined ? { role } : {}),
        ...(agent_label !== undefined ? { agent_label } : {}),
        ...(ttl !== undefined ? { ttl } : {}),
        ...(replace !== undefined ? { replace } : {}),
        ...(reason !== undefined ? { reason } : {}),
        ...(ack_seq !== undefined ? { ack_seq } : {}),
      };
    }
    case 'team_update': {
      rejectUnknownKeys(raw, Object.keys(teamSchemas.team_update.properties));
      const project = parseProjectName(raw.project);
      const work_id = parseIssueId(raw.work_id);
      const role = parseOptionalSlug(raw.role, 'role');
      const session_id = parseRequestId(raw.session_id);
      const note = parseOptionalText(raw.note, 'note', teamBodyLimit);
      const next_step = parseOptionalText(raw.next_step, 'next_step', teamNextStepLimit);
      const evidence = parseOptionalText(raw.evidence, 'evidence', teamEvidenceLimit);
      const blocker = parseOptionalText(raw.blocker, 'blocker', teamNextStepLimit);
      const clear_blocker = raw.clear_blocker === undefined ? undefined : (typeof raw.clear_blocker === 'boolean' ? raw.clear_blocker : (() => { throw new PolylinedbError('invalid_input', 'clear_blocker must be a boolean', 400, { field: 'clear_blocker' }); })());
      const knowledge = raw.knowledge === undefined ? undefined : parseKnowledgeInput(raw.knowledge);
      const retract_knowledge_id = raw.retract_knowledge_id === undefined ? undefined : (() => {
        if (typeof raw.retract_knowledge_id !== 'string' || !knowledgeIdPattern.test(raw.retract_knowledge_id)) {
          throw new PolylinedbError('invalid_input', 'retract_knowledge_id must be a knowledge ID', 400, { field: 'retract_knowledge_id' });
        }
        return raw.retract_knowledge_id;
      })();
      const retract_reason = parseOptionalText(raw.retract_reason, 'retract_reason', teamSummaryLimit);
      const prefix = raw.prefix === undefined ? undefined : parsePrefix(raw.prefix);
      const ack_seq = raw.ack_seq === undefined ? undefined : parseIntRange(raw.ack_seq, 'ack_seq', 0, Number.MAX_SAFE_INTEGER);
      const request_id = parseRequestId(raw.request_id);
      if (
        note === undefined && next_step === undefined && evidence === undefined &&
        blocker === undefined && clear_blocker !== true && knowledge === undefined &&
        retract_knowledge_id === undefined && ack_seq === undefined
      ) {
        throw new PolylinedbError('invalid_input', 'team_update requires at least one change (--note, --next, --evidence, --blocker, knowledge, or --ack-seq)', 400);
      }
      return {
        op: 'team_update',
        project,
        work_id,
        session_id,
        request_id,
        ...(role !== undefined ? { role } : {}),
        ...(note !== undefined ? { note } : {}),
        ...(next_step !== undefined ? { next_step } : {}),
        ...(evidence !== undefined ? { evidence } : {}),
        ...(blocker !== undefined ? { blocker } : {}),
        ...(clear_blocker !== undefined ? { clear_blocker } : {}),
        ...(knowledge !== undefined ? { knowledge } : {}),
        ...(retract_knowledge_id !== undefined ? { retract_knowledge_id } : {}),
        ...(retract_reason !== undefined ? { retract_reason } : {}),
        ...(prefix !== undefined ? { prefix } : {}),
        ...(ack_seq !== undefined ? { ack_seq } : {}),
      };
    }
    case 'team_ask': {
      rejectUnknownKeys(raw, Object.keys(teamSchemas.team_ask.properties));
      const project = parseProjectName(raw.project);
      const to_role = parseSlug(raw.to_role, 'to_role');
      const work_id = parseIssueId(raw.work_id);
      const body = parseText(raw.body, 'body', teamBodyLimit);
      const from_role = parseOptionalSlug(raw.from_role, 'from_role');
      const session_id = raw.session_id === undefined ? undefined : parseRequestId(raw.session_id);
      const prefix = raw.prefix === undefined ? undefined : parsePrefix(raw.prefix);
      const expires_in = raw.expires_in === undefined ? undefined : parseIntRange(raw.expires_in, 'expires_in', 60, 2592000);
      const ack_seq = raw.ack_seq === undefined ? undefined : parseIntRange(raw.ack_seq, 'ack_seq', 0, Number.MAX_SAFE_INTEGER);
      const request_id = parseRequestId(raw.request_id);
      return {
        op: 'team_ask',
        project,
        to_role,
        work_id,
        body,
        request_id,
        ...(from_role !== undefined ? { from_role } : {}),
        ...(session_id !== undefined ? { session_id } : {}),
        ...(prefix !== undefined ? { prefix } : {}),
        ...(expires_in !== undefined ? { expires_in } : {}),
        ...(ack_seq !== undefined ? { ack_seq } : {}),
      };
    }
    case 'team_handoff': {
      rejectUnknownKeys(raw, Object.keys(teamSchemas.team_handoff.properties));
      const project = parseProjectName(raw.project);
      const work_id = parseIssueId(raw.work_id);
      const to_role = parseSlug(raw.to_role, 'to_role');
      const next_step = parseText(raw.next_step, 'next_step', teamNextStepLimit);
      const summary = parseOptionalText(raw.summary, 'summary', teamBodyLimit);
      const evidence = parseOptionalText(raw.evidence, 'evidence', teamEvidenceLimit);
      const from_role = parseOptionalSlug(raw.from_role, 'from_role');
      const session_id = parseRequestId(raw.session_id);
      const prefix = raw.prefix === undefined ? undefined : parsePrefix(raw.prefix);
      const expires_in = raw.expires_in === undefined ? undefined : parseIntRange(raw.expires_in, 'expires_in', 60, 2592000);
      const ack_seq = raw.ack_seq === undefined ? undefined : parseIntRange(raw.ack_seq, 'ack_seq', 0, Number.MAX_SAFE_INTEGER);
      const request_id = parseRequestId(raw.request_id);
      return {
        op: 'team_handoff',
        project,
        work_id,
        to_role,
        next_step,
        session_id,
        request_id,
        ...(summary !== undefined ? { summary } : {}),
        ...(evidence !== undefined ? { evidence } : {}),
        ...(from_role !== undefined ? { from_role } : {}),
        ...(prefix !== undefined ? { prefix } : {}),
        ...(expires_in !== undefined ? { expires_in } : {}),
        ...(ack_seq !== undefined ? { ack_seq } : {}),
      };
    }
    case 'team_done': {
      rejectUnknownKeys(raw, Object.keys(teamSchemas.team_done.properties));
      const project = parseProjectName(raw.project);
      const target = parseText(raw.target, 'target', 64);
      const kind = classifyTeamTarget(target);
      if (kind !== 'request' && kind !== 'work' && kind !== 'work_or_role') {
        throw new PolylinedbError('invalid_input', `team_done target must be a work issue ID or request ID: ${target}`, 400, { field: 'target' });
      }
      const role = parseOptionalSlug(raw.role, 'role');
      const session_id = parseRequestId(raw.session_id);
      const result = parseOptionalText(raw.result, 'result', teamResolutionLimit);
      const evidence = parseOptionalText(raw.evidence, 'evidence', teamEvidenceLimit);
      const outcomeRaw = raw.outcome ?? 'done';
      if (outcomeRaw !== 'done' && outcomeRaw !== 'decline' && outcomeRaw !== 'cancel' && outcomeRaw !== 'return') {
        throw new PolylinedbError('invalid_input', 'outcome must be done, decline, cancel, or return', 400, { field: 'outcome' });
      }
      const reason = parseOptionalText(raw.reason, 'reason', teamResolutionLimit);
      const knowledge = raw.knowledge === undefined ? undefined : parseKnowledgeInput(raw.knowledge);
      const prefix = raw.prefix === undefined ? undefined : parsePrefix(raw.prefix);
      const ack_seq = raw.ack_seq === undefined ? undefined : parseIntRange(raw.ack_seq, 'ack_seq', 0, Number.MAX_SAFE_INTEGER);
      const request_id = parseRequestId(raw.request_id);
      return {
        op: 'team_done',
        project,
        target,
        session_id,
        request_id,
        outcome: outcomeRaw,
        ...(role !== undefined ? { role } : {}),
        ...(result !== undefined ? { result } : {}),
        ...(evidence !== undefined ? { evidence } : {}),
        ...(reason !== undefined ? { reason } : {}),
        ...(knowledge !== undefined ? { knowledge } : {}),
        ...(prefix !== undefined ? { prefix } : {}),
        ...(ack_seq !== undefined ? { ack_seq } : {}),
      };
    }
    default:
      throw new PolylinedbError('invalid_input', `Unknown team operation: ${String(op)}`, 400);
  }
}

function prefixFromIssueId(issueId: string): string {
  const dash = issueId.indexOf('-');
  return dash > 0 ? issueId.slice(0, dash) : 'pd';
}

/** Aborts the whole batch unless the condition holds: schema_version refuses version 0. */
const onlyWhile = (condition: SqlStatement): SqlStatement =>
  ({ sql: `INSERT INTO schema_version(version) SELECT 0 WHERE NOT (${condition.sql})`, params: condition.params });

type IssueRecord = ReturnType<typeof issueRow>;
type ClaimRecord = ReturnType<typeof claimRow>;

const issueUnchanged = (issue: IssueRecord, project: string): SqlStatement => ({
  sql: 'EXISTS(SELECT 1 FROM issues WHERE id = ? AND project = ? AND status_v = ? AND labels_v = ?)',
  params: [issue.id, project, issue.versions.status, issue.versions.labels],
});

// Every claim write raises the revision, so an equal revision means the same lease. An active lease must also still be running.
const claimUnchanged = (issueId: string, claim: ClaimRecord | null, active: boolean): SqlStatement => claim === null
  ? { sql: 'NOT EXISTS(SELECT 1 FROM issue_claims WHERE issue_id = ?)', params: [issueId] }
  : {
      sql: `EXISTS(SELECT 1 FROM issue_claims WHERE issue_id = ? AND incarnation = ? AND revision = ?${active ? ' AND released_at IS NULL AND expires_at > unixepoch()' : ''})`,
      params: [issueId, claim.incarnation, claim.revision],
    };

const storeUnchanged = (incarnation: string): SqlStatement =>
  ({ sql: 'EXISTS(SELECT 1 FROM memory_store_identity WHERE singleton = 1 AND incarnation = ?)', params: [incarnation] });

const requestUnchanged = (request: TeamRequest): SqlStatement => ({
  sql: "EXISTS(SELECT 1 FROM team_requests WHERE id = ? AND project = ? AND version = ? AND (state <> 'open' OR expires_at IS NULL OR expires_at > unixepoch() OR ?))",
  params: [request.id, request.project, request.version, request.expires_at !== null ? 0 : 1],
});

const roleExists = (project: string, slug: string): SqlStatement =>
  ({ sql: 'EXISTS(SELECT 1 FROM roles WHERE project = ? AND slug = ?)', params: [project, slug] });

/** True when a guard, or a uniqueness rule that a competing write won, rolled the batch back. */
const lostRace = (error: unknown): boolean => error instanceof Error && !(error instanceof PolylinedbError)
  && /CHECK constraint failed: version > 0|UNIQUE constraint failed: (?:team_op_receipts|issue_claims)\./.test(error.message);

type Digested = { notifications: NotificationDigest };

async function checkReplay<T extends Digested>(
  db: SqlExecutor,
  project: string,
  requestId: string,
  actor: Actor,
  payload: string,
): Promise<T | undefined> {
  const [res] = await db.batch([
    { sql: 'SELECT request_id, actor, op, payload, result_json FROM team_op_receipts WHERE request_id = ?', params: [requestId] },
  ]);
  const existing = res?.rows[0];
  if (!existing) return undefined;
  const decision = decideReplay({ actor: String(existing.actor), payload: String(existing.payload) }, actor.id, payload);
  if (decision === 'request_conflict') {
    throw new PolylinedbError('request_id_conflict', 'This request_id was already used with a different payload or actor', 409, { request_id: requestId });
  }
  const receipt = JSON.parse(String(existing.result_json)) as { role: string | null; result: Omit<T, 'notifications'> };
  return { ...receipt.result, notifications: await readNotifications(db, project, receipt.role) } as T;
}

/**
 * Writes one operation and its receipt in one transaction, then reads the caller's notifications.
 * The receipt leaves the notifications out: they are what is unread now, so a replay reads them again.
 */
async function commit<T extends Digested>(db: SqlExecutor, actor: Actor, write: {
  op: TeamOperation['op'];
  project: string;
  request_id: string;
  payload: string;
  role: string | null;
  at: string;
  guards: readonly SqlStatement[];
  statements: readonly SqlStatement[];
  result: Omit<T, 'notifications'>;
}): Promise<T> {
  await recordingChanges(db, actor.id).batch([
    ...write.guards.map(onlyWhile),
    ...write.statements,
    {
      sql: 'INSERT INTO team_op_receipts(request_id, actor, op, payload, result_json, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      params: [write.request_id, actor.id, write.op, write.payload, JSON.stringify({ role: write.role, result: write.result }), write.at],
    },
  ]);
  return { ...write.result, notifications: await readNotifications(db, write.project, write.role) } as T;
}

async function readNotifications(
  db: SqlExecutor,
  project: string,
  role: string | null,
  limit = defaultNotificationLimit,
  sinceSeqOverride?: number,
): Promise<NotificationDigest> {
  if (role === null) {
    return { role: null, acked_seq: 0, latest_seq: 0, unread_count: 0, items: [] };
  }
  const [cursorRes, latestRes, countRes, itemsRes] = await db.batch([
    { sql: 'SELECT acked_seq FROM team_read_cursors WHERE project = ? AND recipient_role = ?', params: [project, role] },
    { sql: 'SELECT COALESCE(MAX(seq), 0) AS latest_seq FROM team_notifications WHERE project = ? AND recipient_role = ?', params: [project, role] },
    {
      sql: `SELECT COUNT(*) AS cnt FROM team_notifications WHERE project = ? AND recipient_role = ? AND seq > COALESCE(?, (SELECT acked_seq FROM team_read_cursors WHERE project = ? AND recipient_role = ?), 0)`,
      params: [project, role, sinceSeqOverride ?? null, project, role],
    },
    {
      sql: `SELECT seq, project, recipient_role, kind, ref_id, work_id, actor, summary, created_at
            FROM team_notifications
            WHERE project = ? AND recipient_role = ? AND seq > COALESCE(?, (SELECT acked_seq FROM team_read_cursors WHERE project = ? AND recipient_role = ?), 0)
            ORDER BY seq ASC LIMIT ?`,
      params: [project, role, sinceSeqOverride ?? null, project, role, limit],
    },
  ]);
  const acked_seq = cursorRes?.rows[0] ? Number(cursorRes.rows[0].acked_seq) : 0;
  const latest_seq = latestRes?.rows[0] ? Number(latestRes.rows[0].latest_seq) : 0;
  const unread_count = countRes?.rows[0] ? Number(countRes.rows[0].cnt) : 0;
  const items = (itemsRes?.rows ?? []).map(teamNotificationRow);
  return { role, acked_seq, latest_seq, unread_count, items };
}

function ackStatement(project: string, role: string | null, ackSeq: number | undefined, nowIso: string): SqlStatement[] {
  if (role === null || ackSeq === undefined) return [];
  return [{
    sql: `INSERT INTO team_read_cursors(project, recipient_role, acked_seq, updated_at) VALUES (?, ?, ?, ?)
          ON CONFLICT(project, recipient_role) DO UPDATE SET
            acked_seq = CASE WHEN excluded.acked_seq > team_read_cursors.acked_seq THEN excluded.acked_seq ELSE team_read_cursors.acked_seq END,
            updated_at = excluded.updated_at`,
    params: [project, role, ackSeq, nowIso],
  }];
}

async function resolveCallerRole(db: SqlExecutor, project: string, explicitRole: string | undefined, actor: Actor, sessionId?: string): Promise<string | null> {
  if (explicitRole !== undefined) return explicitRole;
  const [res] = await db.batch([
    sessionId !== undefined
      ? { sql: 'SELECT slug FROM role_holds WHERE project = ? AND actor = ? AND session_id = ? AND ended_at IS NULL ORDER BY started_at DESC LIMIT 1', params: [project, actor.id, sessionId] }
      : { sql: 'SELECT slug FROM role_holds WHERE project = ? AND actor = ? AND ended_at IS NULL ORDER BY started_at DESC LIMIT 1', params: [project, actor.id] },
  ]);
  return res?.rows[0] ? String(res.rows[0].slug) : null;
}

/** Work a caller can start. An agent may start only what a person labeled ready, so an answer never offers it anything else. */
const startableBy = (actor: Actor): SqlStatement => ({
  sql: '(? = 0 OR EXISTS (SELECT 1 FROM json_each(i.labels_json) WHERE json_each.value = ?))',
  params: [actor.kind === 'agent' ? 1 : 0, readyLabel],
});

async function nextReadyCandidates(db: SqlExecutor, project: string, excludeId: string, actor: Actor, limit = 3): Promise<{ id: string; title: string }[]> {
  const [res] = await db.batch([
    {
      sql: `SELECT i.id, i.body FROM issues AS i
            LEFT JOIN issue_claims AS c ON c.issue_id = i.id
            JOIN memory_store_identity AS m ON m.singleton = 1
            WHERE i.project = ? AND i.id <> ? AND i.status = 'open' AND i.type <> 'epic'
              AND NOT EXISTS (SELECT 1 FROM json_each(i.labels_json) WHERE json_each.value IN ('main-lock', 'owner-decision', 'owner-action'))
              AND (c.issue_id IS NULL OR c.incarnation <> m.incarnation OR c.released_at IS NOT NULL OR c.expires_at <= unixepoch())
              AND NOT EXISTS (
                SELECT 1 FROM dependencies AS d JOIN issues AS b ON b.id = d.blocker_id
                WHERE d.dependent_id = i.id AND b.status <> 'closed'
              )
              AND ${startableBy(actor).sql}
            ORDER BY i.priority ASC, i.sort_key ASC LIMIT ?`,
      params: [project, excludeId, ...startableBy(actor).params, limit],
    },
  ]);
  return (res?.rows ?? []).map((row) => ({ id: String(row.id), title: firstLine(String(row.body)) }));
}

async function executeTeamContext(db: SqlExecutor, op: TeamContextOp, actor: Actor): Promise<TeamContextResult> {
  const roleSlug = await resolveCallerRole(db, op.project, op.role, actor);
  const maxBytes = op.max_bytes ?? defaultContextMaxBytes;
  const after = op.after === undefined ? undefined : parseIssueId(op.after);
  const incomingFilter = roleSlug !== null
    ? { sql: "project = ? AND to_role = ? AND state IN ('open', 'accepted')", params: [op.project, roleSlug] }
    : { sql: "project = ? AND state IN ('open', 'accepted')", params: [op.project] };
  // Agents can share one actor, as they do on the cloud, so the actor counts only for a request that names no sending role.
  const outgoingFilter = roleSlug !== null
    ? { sql: 'project = ? AND (from_role = ? OR (from_role IS NULL AND from_actor = ?))', params: [op.project, roleSlug, actor.id] }
    : { sql: 'project = ? AND from_actor = ?', params: [op.project, actor.id] };
  // One order for every page, so the last issue of a page names where the next one starts.
  const workOrder = (alias: string) => `CASE WHEN ${alias}.status = 'in_progress' THEN 0 ELSE 1 END, ${alias}.priority, ${alias}.sort_key`;
  const workFilter: SqlStatement = {
    sql: `i.project = ? AND i.type <> 'epic' AND i.status <> 'closed'${after === undefined ? '' : ` AND (${workOrder('i')}) > (SELECT ${workOrder('page')} FROM issues AS page WHERE page.id = ? AND page.project = ?)`}`,
    params: [op.project, ...(after === undefined ? [] : [after, op.project])],
  };

  const [
    metaRes,
    rolesRes,
    holdsRes,
    goalsRes,
    workRes,
    incomingRes,
    outgoingRes,
    knowledgeRes,
    readyRes,
    totalsRes,
    afterRes,
  ] = await db.batch([
    { sql: 'SELECT incarnation, CAST(unixepoch() AS INTEGER) AS observed_at FROM memory_store_identity WHERE singleton = 1', params: [] },
    { sql: 'SELECT slug, title, charter, reports_to FROM roles WHERE project = ? ORDER BY slug ASC LIMIT 50', params: [op.project] },
    { sql: 'SELECT slug, actor, agent_label, session_id, started_at, report_kind, report_text, waiting_on FROM role_holds WHERE project = ? AND ended_at IS NULL', params: [op.project] },
    { sql: `SELECT id, body, status FROM issues WHERE project = ? AND type = 'epic' AND status <> 'closed' ORDER BY priority ASC, sort_key ASC LIMIT 20`, params: [op.project] },
    {
      sql: `SELECT i.id, i.body, i.status, i.labels_json, i.updated_at,
                   c.incarnation AS claim_incarnation, c.actor AS claim_actor, c.session_id AS claim_session,
                   c.generation AS claim_generation, c.revision AS claim_revision, c.expires_at AS claim_expires_at, c.released_at AS claim_released_at,
                   w.summary, w.next_step, w.evidence, w.blocker
            FROM issues AS i
            LEFT JOIN issue_claims AS c ON c.issue_id = i.id
            LEFT JOIN team_work_state AS w ON w.issue_id = i.id
            WHERE ${workFilter.sql}
            ORDER BY ${workOrder('i')} LIMIT 50`,
      params: workFilter.params,
    },
    {
      // An expired request can no longer be accepted, so it must not take a place from one that can.
      sql: `SELECT * FROM team_requests WHERE ${incomingFilter.sql} AND (state <> 'open' OR expires_at IS NULL OR expires_at > unixepoch())
            ORDER BY CASE WHEN state = 'open' THEN 0 ELSE 1 END, CASE WHEN kind = 'handoff' THEN 0 ELSE 1 END, sort_key ASC LIMIT 30`,
      params: incomingFilter.params,
    },
    {
      sql: `SELECT * FROM team_requests WHERE ${outgoingFilter.sql} ORDER BY CASE WHEN state IN ('open', 'accepted') THEN 0 ELSE 1 END, updated_at DESC, sort_key DESC LIMIT 30`,
      params: outgoingFilter.params,
    },
    {
      sql: `SELECT * FROM team_knowledge WHERE project = ? AND status = 'active' ORDER BY sort_key DESC LIMIT 30`,
      params: [op.project],
    },
    {
      sql: `SELECT i.id, i.body FROM issues AS i
            LEFT JOIN issue_claims AS c ON c.issue_id = i.id
            JOIN memory_store_identity AS m ON m.singleton = 1
            WHERE i.project = ? AND i.status = 'open' AND i.type <> 'epic'
              AND NOT EXISTS (SELECT 1 FROM json_each(i.labels_json) WHERE json_each.value IN ('main-lock', 'owner-decision', 'owner-action'))
              AND (c.issue_id IS NULL OR c.incarnation <> m.incarnation OR c.released_at IS NOT NULL OR c.expires_at <= unixepoch())
              AND NOT EXISTS (
                SELECT 1 FROM dependencies AS d JOIN issues AS b ON b.id = d.blocker_id
                WHERE d.dependent_id = i.id AND b.status <> 'closed'
              )
              AND ${startableBy(actor).sql}
            ORDER BY EXISTS (SELECT 1 FROM json_each(i.labels_json) WHERE json_each.value = ?) DESC, i.priority ASC, i.sort_key ASC LIMIT 10`,
      params: [op.project, ...startableBy(actor).params, `role:${roleSlug ?? ''}`],
    },
    {
      sql: `SELECT (SELECT COUNT(*) FROM issues AS i WHERE ${workFilter.sql}) AS work,
              (SELECT COUNT(*) FROM team_requests WHERE ${incomingFilter.sql} AND (state <> 'open' OR expires_at IS NULL OR expires_at > unixepoch())) AS incoming,
              (SELECT COUNT(*) FROM team_requests WHERE ${outgoingFilter.sql}) AS outgoing,
              (SELECT COUNT(*) FROM team_knowledge WHERE project = ? AND status = 'active') AS knowledge`,
      params: [...workFilter.params, ...incomingFilter.params, ...outgoingFilter.params, op.project],
    },
    after === undefined ? { sql: 'SELECT 1 AS found', params: [] } : { sql: 'SELECT 1 AS found FROM issues WHERE id = ? AND project = ?', params: [after, op.project] },
  ]);
  if (!afterRes?.rows[0]) throw new PolylinedbError('not_found', `Work ${op.after} was not found in project ${op.project}`, 404, { id: op.after, project: op.project });

  const meta = metaRes?.rows[0];
  const incarnation = meta ? String(meta.incarnation) : '';
  const observed_at = meta ? Number(meta.observed_at) : Math.floor(Date.now() / 1000);
  const notifications = await readNotifications(db, op.project, roleSlug, 20, op.since_seq);

  const holdBySlug = new Map<string, Record<string, unknown>>();
  for (const row of holdsRes?.rows ?? []) holdBySlug.set(String(row.slug), row);

  const allWork = await markUnreadable(db, op.project, (workRes?.rows ?? []).map((row) => {
    const labels = JSON.parse(String(row.labels_json)) as string[];
    const observedClaim = row.claim_generation === null || row.claim_generation === undefined
      ? null
      : {
          incarnation: String(row.claim_incarnation),
          actor: String(row.claim_actor),
          session_id: String(row.claim_session),
          generation: Number(row.claim_generation),
          revision: Number(row.claim_revision),
          expires_at: Number(row.claim_expires_at),
          released_at: row.claim_released_at === null || row.claim_released_at === undefined ? null : Number(row.claim_released_at),
        };
    const cState = claimState(observedClaim, incarnation, observed_at);
    return {
      id: String(row.id),
      title: firstLine(String(row.body)),
      status: String(row.status),
      labels,
      claim_state: cState,
      holder_actor: cState === 'active' && observedClaim ? observedClaim.actor : null,
      holder_session: cState === 'active' && observedClaim ? observedClaim.session_id : null,
      summary: row.summary === null || row.summary === undefined ? null : String(row.summary),
      next_step: row.next_step === null || row.next_step === undefined ? null : String(row.next_step),
      evidence: row.evidence === null || row.evidence === undefined ? null : String(row.evidence),
      blocker: row.blocker === null || row.blocker === undefined ? null : String(row.blocker),
      updated_at: String(row.updated_at),
    };
  }));

  const activeWorkCountByRole = new Map<string, number>();
  for (const w of allWork) {
    for (const label of w.labels) {
      if (label.startsWith('role:')) {
        const slug = label.slice('role:'.length);
        activeWorkCountByRole.set(slug, (activeWorkCountByRole.get(slug) ?? 0) + 1);
      }
    }
  }

  const team = (rolesRes?.rows ?? []).map((r) => {
    const slug = String(r.slug);
    const hold = holdBySlug.get(slug);
    return {
      slug,
      title: String(r.title),
      holder_actor: hold ? String(hold.actor) : null,
      holder_label: hold && hold.agent_label !== null ? String(hold.agent_label) : null,
      holder_session: hold ? String(hold.session_id) : null,
      report_kind: hold && hold.report_kind !== null ? String(hold.report_kind) : null,
      report_text: hold && hold.report_text !== null ? String(hold.report_text) : null,
      waiting_on: hold && hold.waiting_on !== null ? String(hold.waiting_on) : null,
      active_work: activeWorkCountByRole.get(slug) ?? 0,
    };
  });

  const roleRowMatch = roleSlug === null ? undefined : (rolesRes?.rows ?? []).find((r) => String(r.slug) === roleSlug);
  const roleHoldMatch = roleSlug === null ? undefined : holdBySlug.get(roleSlug);
  const role = roleRowMatch
    ? {
        slug: String(roleRowMatch.slug),
        title: String(roleRowMatch.title),
        charter: String(roleRowMatch.charter),
        reports_to: roleRowMatch.reports_to === null ? null : String(roleRowMatch.reports_to),
        holder: roleHoldMatch
          ? {
              actor: String(roleHoldMatch.actor),
              agent_label: roleHoldMatch.agent_label === null ? null : String(roleHoldMatch.agent_label),
              session_id: String(roleHoldMatch.session_id),
              started_at: String(roleHoldMatch.started_at),
            }
          : null,
      }
    : null;

  const goals = (goalsRes?.rows ?? []).map((g) => ({
    id: String(g.id),
    title: firstLine(String(g.body)),
    status: String(g.status),
  }));

  const incoming = await markUnreadable(db, op.project, (incomingRes?.rows ?? []).map((r) => {
    const req = teamRequestRow(r);
    return { ...req, state: effectiveRequestState(req, observed_at) };
  }).filter((r) => r.state !== 'expired'));

  const outgoing = await markUnreadable(db, op.project, (outgoingRes?.rows ?? []).map((r) => {
    const req = teamRequestRow(r);
    return { ...req, state: effectiveRequestState(req, observed_at) };
  }));

  const knowledge = await markUnreadable(db, op.project, (knowledgeRes?.rows ?? []).map(teamKnowledgeRow));

  // Prioritize next actions: 1) incoming open handoffs/asks, 2) questions somebody accepted and nobody answered, 3) caller's own
  // in_progress work, 4) ready open work, the caller's role first. The session that accepted a question may be gone, and any holder
  // of the role may answer it, so it stays in the list. An accepted handoff is in the list as work.
  const next: { kind: 'request' | 'work'; id: string; reason: string; title: string }[] = [];
  for (const req of incoming) {
    if (req.state === 'open') {
      next.push({
        kind: 'request',
        id: req.id,
        reason: req.kind === 'handoff' ? `Accept handoff from ${req.from_role ?? req.from_actor}` : `Answer question from ${req.from_role ?? req.from_actor}`,
        title: firstLine(req.body),
      });
    }
  }
  for (const req of incoming) {
    if (req.state === 'accepted' && req.kind === 'ask') {
      next.push({ kind: 'request', id: req.id, reason: `Answer question from ${req.from_role ?? req.from_actor}, accepted and not answered yet`, title: firstLine(req.body) });
    }
  }
  for (const w of allWork) {
    // Agents can share one actor, as they do on the cloud, so a caller with a role is matched by the role alone.
    if (w.status === 'in_progress' && (roleSlug === null ? w.holder_actor === actor.id : w.labels.includes(`role:${roleSlug}`))) {
      next.push({
        kind: 'work',
        id: w.id,
        reason: w.next_step ?? 'Continue active work',
        title: w.title,
      });
    }
  }
  for (const r of readyRes?.rows ?? []) {
    const id = String(r.id);
    if (!next.some((n) => n.kind === 'work' && n.id === id)) {
      next.push({ kind: 'work', id, reason: 'Ready to start', title: firstLine(String(r.body)) });
    }
  }

  const result: TeamContextBody = {
    project: op.project,
    observed_at,
    incarnation,
    role,
    goals,
    team,
    work: allWork,
    requests: { incoming, outgoing },
    knowledge,
    notifications,
    next: next.slice(0, 10),
    cursor: { latest_seq: notifications.latest_seq, next_after: null },
    omitted: { work: 0, requests: 0, knowledge: 0, notifications: 0 },
  };
  const totals = totalsRes?.rows[0] ?? {};
  // Counts what the store holds and this answer leaves out, whether a row limit or the byte limit left it out.
  const accountOmitted = (): void => {
    result.omitted = {
      work: Number(totals.work) - result.work.length,
      requests: Number(totals.incoming) + Number(totals.outgoing) - result.requests.incoming.length - result.requests.outgoing.length,
      knowledge: Number(totals.knowledge) - result.knowledge.length,
      notifications: notifications.unread_count - result.notifications.items.length,
    };
    result.cursor.next_after = result.omitted.work > 0 ? result.work.at(-1)?.id ?? null : null;
  };
  const over = (): boolean => { accountOmitted(); return utf8Bytes(JSON.stringify({ team_context: result })) > maxBytes; };
  // Drops the least urgent rows first, so an incoming request outlives history, knowledge, and other people's work.
  const shrink: [readonly unknown[], number][] = [
    [result.knowledge, 0], [result.work, 1], [result.requests.outgoing, 0], [result.notifications.items, 1],
    [result.requests.incoming, 1], [result.team, 0], [result.goals, 1], [result.next, 1],
  ];
  while (over()) {
    const rows = shrink.find(([list, kept]) => list.length > kept)?.[0] as unknown[] | undefined;
    if (rows === undefined) break;
    rows.pop();
  }
  // One row can still exceed a small budget, because a request body alone may hold 16 KiB. Its text is cut, and its ID leads to the rest.
  for (let limit = 1024; over() && limit >= 64; limit /= 2) {
    const clip = <T extends object>(row: T): T => Object.fromEntries(Object.entries(row).map(([key, value]) =>
      [key, typeof value === 'string' ? truncateBytes(value, limit) : value])) as T;
    result.work = result.work.map(clip);
    result.requests.incoming = result.requests.incoming.map(clip);
    result.notifications.items = result.notifications.items.map(clip);
    result.goals = result.goals.map(clip);
    result.next = result.next.map(clip);
    if (result.role) result.role = clip(result.role);
  }

  return { team_context: result };
}

async function executeTeamStart(db: SqlExecutor, op: TeamStartOp, actor: Actor): Promise<TeamStartResult> {
  const payload = JSON.stringify({
    project: op.project,
    target: op.target,
    role: op.role ?? null,
    session_id: op.session_id,
    agent_label: op.agent_label ?? null,
    ttl: op.ttl ?? defaultTtlSeconds,
    replace: op.replace ?? false,
    reason: op.reason ?? null,
  });
  const replayed = await checkReplay<TeamStartResult>(db, op.project, op.request_id, actor, payload);
  if (replayed !== undefined) return replayed;

  const targetKind = classifyTeamTarget(op.target);
  const nowIso = new Date().toISOString();
  const ttl = op.ttl ?? defaultTtlSeconds;

  // 1. Start a Request (accept ask or atomically accept handoff)
  if (targetKind === 'request') {
    const [metaRes, reqRes] = await db.batch([
      { sql: 'SELECT incarnation, CAST(unixepoch() AS INTEGER) AS now FROM memory_store_identity WHERE singleton = 1', params: [] },
      { sql: 'SELECT * FROM team_requests WHERE id = ? AND project = ?', params: [op.target, op.project] },
    ]);
    const reqRow = reqRes?.rows[0];
    if (!reqRow) throw new PolylinedbError('not_found', `Request ${op.target} was not found in project ${op.project}`, 404, { id: op.target, project: op.project });
    const req = teamRequestRow(reqRow);
    const meta = metaRes?.rows[0];
    const incarnation = String(meta?.incarnation ?? '');
    const now = Number(meta?.now ?? Math.floor(Date.now() / 1000));
    const callerRole = await resolveCallerRole(db, op.project, op.role, actor, op.session_id);
    const decision = decideRequestTransition(req, 'accept', { actor, role: callerRole, session_id: op.session_id }, now);
    if (!decision.accepted) {
      throw new PolylinedbError(decision.reason, `Cannot accept request ${req.id}: ${decision.reason}`, 409, {
        id: req.id,
        state: effectiveRequestState(req, now),
        accepted_by: req.accepted_by,
        to_role: req.to_role,
      });
    }

    if (req.kind === 'ask') {
      const updatedReq: TeamRequest = decision.noop
        ? req
        : {
            ...req,
            state: 'accepted',
            accepted_by: actor.id,
            accepted_session: op.session_id,
            accepted_at: nowIso,
            version: req.version + 1,
            updated_at: nowIso,
          };
      const notifyRole = req.from_role ?? req.to_role;
      const statements: SqlStatement[] = [
        ...ackStatement(op.project, callerRole, op.ack_seq, nowIso),
      ];
      if (!decision.noop) {
        statements.push(
          {
            sql: `UPDATE team_requests SET state = 'accepted', accepted_by = ?, accepted_session = ?, accepted_at = ?, version = version + 1, updated_at = ?
                  WHERE id = ? AND version = ?`,
            params: [actor.id, op.session_id, nowIso, nowIso, req.id, req.version],
          },
          {
            sql: `INSERT INTO team_notifications(project, recipient_role, kind, ref_id, work_id, actor, summary, created_at)
                  VALUES (?, ?, 'request_accepted', ?, ?, ?, ?, ?)`,
            params: [op.project, notifyRole, req.id, req.work_id, actor.id, truncateBytes(`${callerRole ?? actor.id} accepted ${req.id}`, teamNotificationSummaryLimit), nowIso],
          },
        );
      }
      return commit<TeamStartResult>(db, actor, {
        op: 'team_start', project: op.project, request_id: op.request_id, payload, role: callerRole, at: nowIso,
        guards: [requestUnchanged(req)], statements, result: { started: 'request', target: req.id, request: updatedReq },
      });
    }

    // Atomic handoff acceptance: verify work, swap claim ownership & role label, and mark request accepted in ONE transaction.
    const [issueRes, claimRes] = await db.batch([
      { sql: 'SELECT * FROM issues WHERE id = ? AND project = ?', params: [req.work_id, op.project] },
      { sql: 'SELECT * FROM issue_claims WHERE issue_id = ?', params: [req.work_id] },
    ]);
    const issueRaw = issueRes?.rows[0];
    if (!issueRaw) throw new PolylinedbError('not_found', `Work ${req.work_id} was not found in project ${op.project}`, 404, { id: req.work_id });
    const issue = issueRow(issueRaw);
    if (issue.status === 'closed') {
      throw new PolylinedbError('handoff_stale', `Work ${req.work_id} is already closed`, 409, { id: req.id, work_id: req.work_id });
    }
    const currentClaim = claimRes?.rows[0] ? claimRow(claimRes.rows[0]) : null;
    const claimIsActive = claimState(currentClaim, incarnation, now) === 'active';
    const senderHolds = currentClaim !== null && currentClaim.actor === req.from_actor && currentClaim.session_id === req.from_session;
    // Another session's lease is not the sender's to give away, and a status that moved means the work is no longer what was offered.
    if ((claimIsActive && !senderHolds) || (req.expected_work_version !== null && issue.versions.status !== req.expected_work_version)) {
      throw new PolylinedbError('handoff_stale', `Work ${req.work_id} changed after handoff ${req.id} was offered; ask the sender for a new handoff`, 409, { id: req.id, work_id: req.work_id });
    }
    if (actor.kind === 'agent' && !issue.labels.includes(readyLabel) && currentClaim === null) {
      throw new PolylinedbError('not_ready', `An agent can accept work only when it is ready or actively handed off`, 409, { id: req.work_id });
    }

    const nextGeneration = currentClaim ? currentClaim.generation + 1 : 1;
    const nextRevision = currentClaim ? currentClaim.revision + 1 : 1;
    const expiresAt = now + ttl;
    const newLabels = [
      ...issue.labels.filter((l) => !l.startsWith('role:')),
      `role:${req.to_role}`,
    ];
    const labelsJson = JSON.stringify([...new Set(newLabels)].sort());
    const statusUpdate = issue.type === 'epic' ? issue.status : 'in_progress';
    const nextStatusV = statusUpdate === issue.status ? issue.versions.status : issue.versions.status + 1;
    const notifyRole = req.from_role ?? req.to_role;

    const batchStatements: SqlStatement[] = [
      {
        sql: `UPDATE team_requests SET state = 'accepted', accepted_by = ?, accepted_session = ?, accepted_at = ?, version = version + 1, updated_at = ?
              WHERE id = ? AND version = ?`,
        params: [actor.id, op.session_id, nowIso, nowIso, req.id, req.version],
      },
      // Release old claim in claim_requests history if one existed, then atomically transfer issue_claims to acceptor.
      ...(currentClaim && claimState(currentClaim, incarnation, now) === 'active'
        ? (() => {
            const relId = crypto.randomUUID();
            const relPayload = canonicalClaimPayload({
              op: 'claim_release',
              claim_proof: { issue_id: req.work_id, incarnation, session_id: currentClaim.session_id, generation: currentClaim.generation },
              expected_revision: currentClaim.revision,
              request_id: relId,
            });
            return [{
              sql: `INSERT INTO claim_requests(request_id, actor, payload, issue_id, incarnation, session_id, agent_label, generation, revision, acquired_at, changed_at, expires_at, released_at, created_at, outcome)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'released')`,
              params: [
                relId, currentClaim.actor, relPayload,
                req.work_id, incarnation, currentClaim.session_id, currentClaim.agent_label,
                currentClaim.generation, currentClaim.revision + 1, currentClaim.acquired_at, now, currentClaim.expires_at, now, now,
              ],
            }];
          })()
        : []),
      {
        sql: `INSERT INTO issue_claims(issue_id, incarnation, actor, session_id, agent_label, generation, revision, acquired_at, changed_at, expires_at, released_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)
              ON CONFLICT(issue_id) DO UPDATE SET
                incarnation = excluded.incarnation,
                actor = excluded.actor,
                session_id = excluded.session_id,
                agent_label = excluded.agent_label,
                generation = excluded.generation,
                revision = excluded.revision,
                acquired_at = excluded.acquired_at,
                changed_at = excluded.changed_at,
                expires_at = excluded.expires_at,
                released_at = NULL`,
        params: [
          req.work_id, incarnation, actor.id, op.session_id, op.agent_label ?? null,
          nextGeneration, currentClaim && claimState(currentClaim, incarnation, now) === 'active' ? nextRevision + 1 : nextRevision,
          now, now, expiresAt,
        ],
      },
      (() => {
        const acqId = crypto.randomUUID();
        const acqPayload = canonicalClaimPayload({
          op: 'claim_acquire',
          issue_id: req.work_id,
          incarnation,
          session_id: op.session_id,
          request_id: acqId,
          ttl,
          ...(op.agent_label !== undefined ? { agent_label: op.agent_label } : {}),
        });
        return {
          sql: `INSERT INTO claim_requests(request_id, actor, payload, issue_id, incarnation, session_id, agent_label, generation, revision, acquired_at, changed_at, expires_at, released_at, created_at, outcome)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, 'acquired')`,
          params: [
            acqId, actor.id, acqPayload,
            req.work_id, incarnation, op.session_id, op.agent_label ?? null,
            nextGeneration, currentClaim && claimState(currentClaim, incarnation, now) === 'active' ? nextRevision + 1 : nextRevision,
            now, now, expiresAt, now,
          ],
        };
      })(),
      {
        sql: `UPDATE issues SET status = ?, status_v = ?, labels_json = ?, labels_v = labels_v + 1, updated_at = ?, updated_by = ?
              WHERE id = ?`,
        params: [statusUpdate, nextStatusV, labelsJson, nowIso, actor.id, req.work_id],
      },
      {
        sql: `INSERT INTO team_notifications(project, recipient_role, kind, ref_id, work_id, actor, summary, created_at)
              VALUES (?, ?, 'handoff_accepted', ?, ?, ?, ?, ?)`,
        params: [op.project, notifyRole, req.id, req.work_id, actor.id, truncateBytes(`${req.to_role} accepted handoff ${req.id} for ${req.work_id}`, teamNotificationSummaryLimit), nowIso],
      },
      ...ackStatement(op.project, callerRole ?? req.to_role, op.ack_seq, nowIso),
    ];

    const updatedReq: TeamRequest = {
      ...req,
      state: 'accepted',
      accepted_by: actor.id,
      accepted_session: op.session_id,
      accepted_at: nowIso,
      version: req.version + 1,
      updated_at: nowIso,
    };
    return commit<TeamStartResult>(db, actor, {
      op: 'team_start', project: op.project, request_id: op.request_id, payload, role: callerRole ?? req.to_role, at: nowIso,
      guards: [storeUnchanged(incarnation), requestUnchanged(req), claimUnchanged(req.work_id, currentClaim, claimIsActive), issueUnchanged(issue, op.project)],
      statements: batchStatements,
      result: {
        started: 'request',
        target: req.id,
        request: updatedReq,
        work: { id: req.work_id, status: statusUpdate, labels: JSON.parse(labelsJson), claim_generation: nextGeneration, expires_at: expiresAt },
      },
    });
  }

  // 2. Resolve work vs role for work / role / work_or_role
  const [metaRes, issueLookup, roleLookup] = await db.batch([
    { sql: 'SELECT incarnation, CAST(unixepoch() AS INTEGER) AS now FROM memory_store_identity WHERE singleton = 1', params: [] },
    targetKind === 'work' || targetKind === 'work_or_role'
      ? { sql: 'SELECT * FROM issues WHERE id = ? AND project = ?', params: [op.target, op.project] }
      : { sql: 'SELECT 1 WHERE 0', params: [] },
    targetKind === 'role' || targetKind === 'work_or_role'
      ? { sql: 'SELECT * FROM roles WHERE project = ? AND slug = ?', params: [op.project, op.target] }
      : { sql: 'SELECT 1 WHERE 0', params: [] },
  ]);

  const incarnation = String(metaRes?.rows[0]?.incarnation ?? '');
  const now = Number(metaRes?.rows[0]?.now ?? Math.floor(Date.now() / 1000));

  // 2a. Start a Work issue
  if (issueLookup?.rows[0]) {
    const issue = issueRow(issueLookup.rows[0]);
    if (issue.labels.includes('main-lock')) {
      throw new PolylinedbError('invalid_input', 'main-lock cannot be started through team_start', 409, { id: issue.id });
    }
    if (actor.kind === 'agent' && !issue.labels.includes(readyLabel)) {
      throw new PolylinedbError('not_ready', `An agent can start only an issue labeled ${readyLabel}`, 409, { id: issue.id });
    }
    if (issue.status === 'closed') {
      throw new PolylinedbError('conflict', `Work ${issue.id} is closed; reopen it before starting it`, 409, { id: issue.id });
    }
    const [claimRes, blockerRes] = await db.batch([
      { sql: 'SELECT * FROM issue_claims WHERE issue_id = ?', params: [issue.id] },
      { sql: `SELECT ${activeBlockerExists('issues.id')} AS blocked FROM issues WHERE id = ?`, params: [issue.id] },
    ]);
    // Starting moves the status to in_progress, which an active prerequisite refuses for every other status write too.
    const startsNow = issue.type !== 'epic' && issue.status !== 'in_progress';
    if (startsNow && Number(blockerRes?.rows[0]?.blocked) === 1) {
      throw new PolylinedbError('dependency_blocked', `Work ${issue.id} has active prerequisites`, 409, { id: issue.id, next_candidates: await nextReadyCandidates(db, op.project, issue.id, actor) });
    }
    const current = claimRes?.rows[0] ? claimRow(claimRes.rows[0]) : null;
    const state = claimState(current, incarnation, now);
    if (state === 'active' && current !== null && (current.actor !== actor.id || current.session_id !== op.session_id)) {
      const candidates = await nextReadyCandidates(db, op.project, issue.id, actor);
      throw new PolylinedbError('claim_conflict', `Work ${issue.id} is already held by ${current.actor}`, 409, {
        id: issue.id,
        current_holder: { actor: current.actor, session_id: current.session_id, agent_label: current.agent_label, expires_at: current.expires_at },
        next_candidates: candidates,
      });
    }

    const callerRole = await resolveCallerRole(db, op.project, op.role, actor, op.session_id);
    const sameActive = state === 'active' && current !== null && current.actor === actor.id && current.session_id === op.session_id;
    const generation = sameActive ? current.generation : (current ? current.generation + 1 : 1);
    const revision = current ? current.revision + 1 : 1;
    const acquiredAt = sameActive ? current.acquired_at : now;
    const expiresAt = now + ttl;
    const nextStatus = issue.type === 'epic' ? issue.status : 'in_progress';
    const nextStatusV = nextStatus === issue.status ? issue.versions.status : issue.versions.status + 1;
    const updatedLabels = callerRole !== null && !issue.labels.includes(`role:${callerRole}`)
      ? [...new Set([...issue.labels, `role:${callerRole}`])].sort()
      : issue.labels;
    const labelsChanged = JSON.stringify(updatedLabels) !== JSON.stringify(issue.labels);

    const claimReqId = crypto.randomUUID();
    const claimReqPayload = sameActive && current !== null
      ? canonicalClaimPayload({
          op: 'claim_renew',
          claim_proof: { issue_id: issue.id, incarnation, session_id: op.session_id, generation },
          expected_revision: current.revision,
          request_id: claimReqId,
          ttl,
        })
      : canonicalClaimPayload({
          op: 'claim_acquire',
          issue_id: issue.id,
          incarnation,
          session_id: op.session_id,
          request_id: claimReqId,
          ttl,
          ...(op.agent_label !== undefined ? { agent_label: op.agent_label } : {}),
        });
    const statements: SqlStatement[] = [
      current === null
        ? {
            sql: `INSERT INTO issue_claims(issue_id, incarnation, actor, session_id, agent_label, generation, revision, acquired_at, changed_at, expires_at, released_at)
                  VALUES (?, ?, ?, ?, ?, 1, 1, ?, ?, ?, NULL)`,
            params: [issue.id, incarnation, actor.id, op.session_id, op.agent_label ?? null, now, now, expiresAt],
          }
        : {
            sql: `UPDATE issue_claims SET incarnation = ?, actor = ?, session_id = ?, agent_label = ?, generation = ?, revision = ?, acquired_at = ?, changed_at = ?, expires_at = ?, released_at = NULL
                  WHERE issue_id = ? AND revision = ?`,
            params: [incarnation, actor.id, op.session_id, op.agent_label ?? null, generation, revision, acquiredAt, now, expiresAt, issue.id, current.revision],
          },
      {
        sql: `INSERT INTO claim_requests(request_id, actor, payload, issue_id, incarnation, session_id, agent_label, generation, revision, acquired_at, changed_at, expires_at, released_at, created_at, outcome)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
        params: [
          claimReqId, actor.id, claimReqPayload, issue.id, incarnation, op.session_id, op.agent_label ?? null,
          generation, revision, acquiredAt, now, expiresAt, now, sameActive ? 'renewed' : 'acquired',
        ],
      },
      {
        sql: `UPDATE issues SET status = ?, status_v = ?, labels_json = ?, labels_v = ?, updated_at = ?, updated_by = ?
              WHERE id = ?`,
        params: [
          nextStatus, nextStatusV, JSON.stringify(updatedLabels),
          labelsChanged ? issue.versions.labels + 1 : issue.versions.labels,
          nowIso, actor.id, issue.id,
        ],
      },
      ...ackStatement(op.project, callerRole, op.ack_seq, nowIso),
    ];

    return commit<TeamStartResult>(db, actor, {
      op: 'team_start', project: op.project, request_id: op.request_id, payload, role: callerRole, at: nowIso,
      guards: [
        storeUnchanged(incarnation), claimUnchanged(issue.id, current, state === 'active'), issueUnchanged(issue, op.project),
        ...(startsNow ? [{ sql: `NOT ${activeBlockerExists('?')}`, params: [issue.id] }] : []),
      ],
      statements,
      result: {
        started: 'work',
        target: issue.id,
        work: { id: issue.id, status: nextStatus, labels: updatedLabels, claim_generation: generation, expires_at: expiresAt },
      },
    });
  }

  // 2b. Start (hold) a Role
  if (roleLookup?.rows[0]) {
    const slug = String(roleLookup.rows[0].slug);
    const [holdRes] = await db.batch([
      { sql: 'SELECT hold_id, actor, session_id FROM role_holds WHERE project = ? AND slug = ? AND ended_at IS NULL', params: [op.project, slug] },
    ]);
    const existingHold = holdRes?.rows[0];
    // The roles domain owns turns. Its hold is keyed by the request ID, so a retry before the receipt lands finds the same turn.
    const holdId = existingHold && String(existingHold.actor) === actor.id && String(existingHold.session_id) === op.session_id
      ? String(existingHold.hold_id)
      : await (async () => {
          if (op.replace === true && op.reason === undefined) {
            throw new PolylinedbError('invalid_input', 'reason is required when replacing an active role holder', 400, { field: 'reason' });
          }
          const opened = await executeRoleOperation(db, {
            op: 'role_hold', project: op.project, slug, session_id: op.session_id, request_id: op.request_id,
            ...(op.agent_label !== undefined ? { agent_label: op.agent_label } : {}),
            ...(op.replace === true ? { replace: true as const, reason: op.reason! } : {}),
          }, actor);
          if (!('hold' in opened)) throw new PolylinedbError('storage_error', 'The role hold is unavailable', 503);
          return opened.hold.hold_id;
        })();
    return commit<TeamStartResult>(db, actor, {
      op: 'team_start', project: op.project, request_id: op.request_id, payload, role: slug, at: nowIso, guards: [],
      statements: ackStatement(op.project, slug, op.ack_seq, nowIso),
      result: { started: 'role', target: slug, role_hold: { slug, hold_id: holdId, session_id: op.session_id } },
    });
  }

  throw new PolylinedbError('not_found', `Target ${op.target} was not found in project ${op.project}`, 404, { target: op.target, project: op.project });
}

async function assertWorkOwnership(
  db: SqlExecutor,
  project: string,
  workId: string,
  actor: Actor,
  sessionId: string,
): Promise<{ issue: IssueRecord; claim: ClaimRecord | null; incarnation: string; now: number; guards: SqlStatement[] }> {
  const [metaRes, issueRes, claimRes] = await db.batch([
    { sql: 'SELECT incarnation, CAST(unixepoch() AS INTEGER) AS now FROM memory_store_identity WHERE singleton = 1', params: [] },
    { sql: 'SELECT * FROM issues WHERE id = ? AND project = ?', params: [workId, project] },
    { sql: 'SELECT * FROM issue_claims WHERE issue_id = ?', params: [workId] },
  ]);
  const issueRaw = issueRes?.rows[0];
  if (!issueRaw) throw new PolylinedbError('not_found', `Work ${workId} was not found in project ${project}`, 404, { id: workId, project });
  const issue = issueRow(issueRaw);
  const incarnation = String(metaRes?.rows[0]?.incarnation ?? '');
  const now = Number(metaRes?.rows[0]?.now ?? Math.floor(Date.now() / 1000));
  const claim = claimRes?.rows[0] ? claimRow(claimRes.rows[0]) : null;
  const cState = claimState(claim, incarnation, now);

  // Strict fencing: if an active claim exists, ONLY that actor + session may mutate the work (prevents stale session writes).
  if (cState === 'active' && claim !== null) {
    if (claim.actor !== actor.id || claim.session_id !== sessionId) {
      throw new PolylinedbError('claim_required', `Work ${workId} is currently held by another session (${claim.actor})`, 409, {
        id: workId,
        current_holder: { actor: claim.actor, session_id: claim.session_id, expires_at: claim.expires_at },
      });
    }
    return { issue, claim, incarnation, now, guards: [storeUnchanged(incarnation), claimUnchanged(workId, claim, true)] };
  }

  // Without an active claim an agent must start first, and so must a person whose lease expired or came from another store with a transfer.
  if (actor.kind === 'agent' || cState === 'expired' || cState === 'invalidated') {
    throw new PolylinedbError('claim_required', `No active lease held by this session for ${workId}. Run pd start ${workId} first.`, 409, {
      id: workId,
      claim_state: cState,
    });
  }

  return { issue, claim, incarnation, now, guards: [storeUnchanged(incarnation), claimUnchanged(workId, claim, false)] };
}

async function requireKnowledge(db: SqlExecutor, project: string, id: string): Promise<void> {
  const [found] = await db.batch([{ sql: 'SELECT id FROM team_knowledge WHERE id = ? AND project = ?', params: [id, project] }]);
  if (!found?.rows[0]) throw new PolylinedbError('not_found', `Knowledge ${id} was not found in project ${project}`, 404, { id });
}

/** A request to a role that nobody holds waits for its next holder. One to a role that does not exist would wait forever. */
async function requireRole(db: SqlExecutor, project: string, slug: string): Promise<SqlStatement[]> {
  // A person answers for owner without a role record.
  if (slug === 'owner') return [];
  const [found] = await db.batch([{ sql: 'SELECT slug FROM roles WHERE project = ? AND slug = ?', params: [project, slug] }]);
  if (!found?.rows[0]) throw new PolylinedbError('not_found', `Role ${slug} was not found in project ${project}`, 404, { role: slug, project });
  return [roleExists(project, slug)];
}

async function allocateKnowledgeId(db: SqlExecutor, prefix: string): Promise<{ id: string; sortKey: string }> {
  const [res] = await db.batch([
    {
      sql: `INSERT INTO team_knowledge_counters(prefix, last_number) VALUES (?, 1)
            ON CONFLICT(prefix) DO UPDATE SET last_number = last_number + 1 RETURNING last_number`,
      params: [prefix],
    },
  ]);
  const num = Number(res?.rows[0]?.last_number ?? 1);
  return { id: `${prefix}-k${num}`, sortKey: paddedSortKey(prefix, 'k', num) };
}

async function allocateRequestId(db: SqlExecutor, prefix: string): Promise<{ id: string; sortKey: string }> {
  const [res] = await db.batch([
    {
      sql: `INSERT INTO team_request_counters(prefix, last_number) VALUES (?, 1)
            ON CONFLICT(prefix) DO UPDATE SET last_number = last_number + 1 RETURNING last_number`,
      params: [prefix],
    },
  ]);
  const num = Number(res?.rows[0]?.last_number ?? 1);
  return { id: `${prefix}-r${num}`, sortKey: paddedSortKey(prefix, 'r', num) };
}

async function executeTeamUpdate(db: SqlExecutor, op: TeamUpdateOp, actor: Actor): Promise<TeamUpdateResult> {
  const payload = JSON.stringify({
    project: op.project,
    work_id: op.work_id,
    role: op.role ?? null,
    session_id: op.session_id,
    note: op.note ?? null,
    next_step: op.next_step ?? null,
    evidence: op.evidence ?? null,
    blocker: op.blocker ?? null,
    clear_blocker: op.clear_blocker ?? false,
    knowledge: op.knowledge ?? null,
    retract_knowledge_id: op.retract_knowledge_id ?? null,
    retract_reason: op.retract_reason ?? null,
  });
  const replayed = await checkReplay<TeamUpdateResult>(db, op.project, op.request_id, actor, payload);
  if (replayed !== undefined) return replayed;

  const { issue, guards } = await assertWorkOwnership(db, op.project, op.work_id, actor, op.session_id);
  const callerRole = await resolveCallerRole(db, op.project, op.role, actor, op.session_id);
  const nowIso = new Date().toISOString();

  const [existingStateRes] = await db.batch([
    { sql: 'SELECT * FROM team_work_state WHERE issue_id = ?', params: [op.work_id] },
  ]);
  const prev = existingStateRes?.rows[0] ? teamWorkStateRow(existingStateRes.rows[0]) : null;
  const nextState: TeamWorkState = {
    issue_id: op.work_id,
    summary: op.note !== undefined ? truncateBytes(op.note, teamSummaryLimit) : (prev?.summary ?? null),
    next_step: op.next_step !== undefined ? op.next_step : (prev?.next_step ?? null),
    evidence: op.evidence !== undefined ? op.evidence : (prev?.evidence ?? null),
    blocker: op.clear_blocker === true ? null : (op.blocker !== undefined ? op.blocker : (prev?.blocker ?? null)),
    updated_at: nowIso,
    updated_by: actor.id,
  };

  let createdKnowledge: TeamKnowledge | undefined;
  let retractedKnowledge: TeamKnowledge | undefined;
  const statements: SqlStatement[] = [
    {
      sql: `INSERT INTO team_work_state(issue_id, summary, next_step, evidence, blocker, updated_at, updated_by)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(issue_id) DO UPDATE SET
              summary = excluded.summary,
              next_step = excluded.next_step,
              evidence = excluded.evidence,
              blocker = excluded.blocker,
              updated_at = excluded.updated_at,
              updated_by = excluded.updated_by`,
      params: [nextState.issue_id, nextState.summary, nextState.next_step, nextState.evidence, nextState.blocker, nowIso, actor.id],
    },
    ...ackStatement(op.project, callerRole, op.ack_seq, nowIso),
  ];

  if (op.note !== undefined || op.next_step !== undefined || op.evidence !== undefined || op.blocker !== undefined) {
    const parts: string[] = [];
    if (op.note) parts.push(op.note);
    if (op.next_step) parts.push(`Next: ${op.next_step}`);
    if (op.evidence) parts.push(`Evidence: ${op.evidence}`);
    if (op.blocker) parts.push(`Blocker: ${op.blocker}`);
    statements.push({
      sql: 'INSERT INTO comments(id, issue_id, body, created_at, created_by) VALUES (?, ?, ?, ?, ?)',
      params: [crypto.randomUUID(), op.work_id, parts.join('\n'), nowIso, actor.id],
    });
  }

  // A new blocker reaches the role that can clear it and every role still waiting on this work, once per text.
  if (nextState.blocker !== null && nextState.blocker !== prev?.blocker) {
    statements.push({
      sql: `INSERT INTO team_notifications(project, recipient_role, kind, ref_id, work_id, actor, summary, created_at)
            SELECT ?, role, 'work_blocked', ?, ?, ?, ?, ? FROM (
              SELECT COALESCE((SELECT reports_to FROM roles WHERE project = ? AND slug = ?), 'owner') AS role
              UNION SELECT from_role FROM team_requests WHERE project = ? AND work_id = ? AND state IN ('open', 'accepted')
            ) WHERE role IS NOT NULL AND role IS NOT ? ORDER BY role`,
      params: [op.project, issue.id, issue.id, actor.id, truncateBytes(`${callerRole ?? actor.id} is blocked on ${issue.id}: ${firstLine(nextState.blocker)}`, teamNotificationSummaryLimit), nowIso,
        op.project, callerRole, op.project, issue.id, callerRole],
    });
  }

  // Claim activity is persisted in team_work_state and comments; issue_claims stores lease state only.

  if (op.knowledge !== undefined) {
    if (op.knowledge.supersedes_id !== undefined) {
      await requireKnowledge(db, op.project, op.knowledge.supersedes_id);
      statements.push({
        sql: `UPDATE team_knowledge SET status = 'superseded', updated_at = ?, updated_by = ? WHERE id = ? AND project = ?`,
        params: [nowIso, actor.id, op.knowledge.supersedes_id, op.project],
      });
    }
    const prefix = op.prefix ?? prefixFromIssueId(issue.id);
    const { id: kid, sortKey } = await allocateKnowledgeId(db, prefix);
    createdKnowledge = {
      id: kid,
      project: op.project,
      work_id: op.work_id,
      kind: op.knowledge.kind,
      status: 'active',
      supersedes_id: op.knowledge.supersedes_id ?? null,
      summary: op.knowledge.summary,
      reason: op.knowledge.reason ?? null,
      source_ref: op.knowledge.source_ref ?? null,
      created_at: nowIso,
      created_by: actor.id,
      updated_at: nowIso,
      updated_by: actor.id,
    };
    statements.push({
      sql: `INSERT INTO team_knowledge(id, sort_key, project, work_id, kind, status, supersedes_id, summary, reason, source_ref, created_at, created_by, updated_at, updated_by)
            VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?, ?, ?, ?)`,
      params: [
        createdKnowledge.id, sortKey, op.project, op.work_id, createdKnowledge.kind,
        createdKnowledge.supersedes_id, createdKnowledge.summary, createdKnowledge.reason, createdKnowledge.source_ref,
        nowIso, actor.id, nowIso, actor.id,
      ],
    });
  }

  if (op.retract_knowledge_id !== undefined) {
    const [kRes] = await db.batch([
      { sql: 'SELECT * FROM team_knowledge WHERE id = ? AND project = ?', params: [op.retract_knowledge_id, op.project] },
    ]);
    const kRow = kRes?.rows[0];
    if (!kRow) {
      throw new PolylinedbError('not_found', `Knowledge ${op.retract_knowledge_id} was not found in project ${op.project}`, 404, { id: op.retract_knowledge_id });
    }
    const currentK = teamKnowledgeRow(kRow);
    retractedKnowledge = {
      ...currentK,
      status: 'retracted',
      reason: op.retract_reason ?? currentK.reason,
      updated_at: nowIso,
      updated_by: actor.id,
    };
    statements.push({
      sql: `UPDATE team_knowledge SET status = 'retracted', reason = ?, updated_at = ?, updated_by = ? WHERE id = ? AND project = ?`,
      params: [retractedKnowledge.reason, nowIso, actor.id, op.retract_knowledge_id, op.project],
    });
    // The roles that asked or answered on that work are the ones that may still act on the retracted entry.
    if (currentK.work_id !== null) {
      statements.push({
        sql: `INSERT INTO team_notifications(project, recipient_role, kind, ref_id, work_id, actor, summary, created_at)
              SELECT ?, role, 'knowledge_retracted', ?, ?, ?, ?, ? FROM (
                SELECT from_role AS role FROM team_requests WHERE project = ? AND work_id = ?
                UNION SELECT to_role FROM team_requests WHERE project = ? AND work_id = ?
              ) WHERE role IS NOT NULL AND role IS NOT ? ORDER BY role`,
        params: [op.project, retractedKnowledge.id, currentK.work_id, actor.id, truncateBytes(`Retracted ${retractedKnowledge.id}: ${retractedKnowledge.reason ?? retractedKnowledge.summary}`, teamNotificationSummaryLimit), nowIso,
          op.project, currentK.work_id, op.project, currentK.work_id, callerRole],
      });
    }
  }

  return commit<TeamUpdateResult>(db, actor, {
    op: 'team_update', project: op.project, request_id: op.request_id, payload, role: callerRole, at: nowIso, guards, statements,
    result: {
      work_id: op.work_id,
      work_state: nextState,
      ...(createdKnowledge ? { knowledge: createdKnowledge } : {}),
      ...(retractedKnowledge ? { retracted: retractedKnowledge } : {}),
    },
  });
}

async function executeTeamAsk(db: SqlExecutor, op: TeamAskOp, actor: Actor): Promise<TeamAskResult> {
  const payload = JSON.stringify({
    project: op.project,
    to_role: op.to_role,
    work_id: op.work_id,
    body: op.body,
    from_role: op.from_role ?? null,
    expires_in: op.expires_in ?? null,
  });
  const replayed = await checkReplay<TeamAskResult>(db, op.project, op.request_id, actor, payload);
  if (replayed !== undefined) return replayed;

  const [metaRes, issueRes] = await db.batch([
    { sql: 'SELECT CAST(unixepoch() AS INTEGER) AS now', params: [] },
    { sql: 'SELECT id FROM issues WHERE id = ? AND project = ?', params: [op.work_id, op.project] },
  ]);
  if (!issueRes?.rows[0]) {
    throw new PolylinedbError('not_found', `Work ${op.work_id} was not found in project ${op.project}`, 404, { id: op.work_id, project: op.project });
  }
  const guards = await requireRole(db, op.project, op.to_role);
  const now = Number(metaRes?.rows[0]?.now ?? Math.floor(Date.now() / 1000));
  const nowIso = new Date().toISOString();
  const fromRole = await resolveCallerRole(db, op.project, op.from_role, actor, op.session_id);
  const prefix = op.prefix ?? prefixFromIssueId(op.work_id);
  const { id, sortKey } = await allocateRequestId(db, prefix);
  const expiresAt = op.expires_in !== undefined ? now + op.expires_in : null;

  const req: TeamRequest = {
    id,
    project: op.project,
    kind: 'ask',
    work_id: op.work_id,
    from_role: fromRole,
    from_actor: actor.id,
    from_session: op.session_id ?? null,
    to_role: op.to_role,
    state: 'open',
    body: op.body,
    next_step: null,
    evidence: null,
    expected_work_version: null,
    accepted_by: null,
    accepted_session: null,
    accepted_at: null,
    resolution: null,
    resolved_by: null,
    resolved_at: null,
    version: 1,
    expires_at: expiresAt,
    created_at: nowIso,
    updated_at: nowIso,
  };

  const statements: SqlStatement[] = [
    {
      sql: `INSERT INTO team_requests(id, sort_key, project, kind, work_id, from_role, from_actor, from_session, to_role, state, body, next_step, evidence, expected_work_version, accepted_by, accepted_session, accepted_at, resolution, resolved_by, resolved_at, version, expires_at, created_at, updated_at)
            VALUES (?, ?, ?, 'ask', ?, ?, ?, ?, ?, 'open', ?, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 1, ?, ?, ?)`,
      params: [id, sortKey, op.project, op.work_id, fromRole, actor.id, op.session_id ?? null, op.to_role, op.body, expiresAt, nowIso, nowIso],
    },
    {
      sql: `INSERT INTO team_notifications(project, recipient_role, kind, ref_id, work_id, actor, summary, created_at)
            VALUES (?, ?, 'request_created', ?, ?, ?, ?, ?)`,
      params: [op.project, op.to_role, id, op.work_id, actor.id, truncateBytes(`${fromRole ?? actor.id} asked (${id}) on ${op.work_id}: ${firstLine(op.body)}`, teamNotificationSummaryLimit), nowIso],
    },
    ...ackStatement(op.project, fromRole, op.ack_seq, nowIso),
  ];

  return commit<TeamAskResult>(db, actor, {
    op: 'team_ask', project: op.project, request_id: op.request_id, payload, role: fromRole, at: nowIso,
    guards: [{ sql: 'EXISTS(SELECT 1 FROM issues WHERE id = ? AND project = ?)', params: [op.work_id, op.project] }, ...guards],
    statements, result: { request: req },
  });
}

async function executeTeamHandoff(db: SqlExecutor, op: TeamHandoffOp, actor: Actor): Promise<TeamHandoffResult> {
  const payload = JSON.stringify({
    project: op.project,
    work_id: op.work_id,
    to_role: op.to_role,
    next_step: op.next_step,
    summary: op.summary ?? null,
    evidence: op.evidence ?? null,
    from_role: op.from_role ?? null,
    session_id: op.session_id,
    expires_in: op.expires_in ?? null,
  });
  const replayed = await checkReplay<TeamHandoffResult>(db, op.project, op.request_id, actor, payload);
  if (replayed !== undefined) return replayed;

  const { issue, now, guards } = await assertWorkOwnership(db, op.project, op.work_id, actor, op.session_id);
  if (issue.status === 'closed') throw new PolylinedbError('conflict', `Work ${issue.id} is closed and cannot be handed off`, 409, { id: issue.id });
  const recipient = await requireRole(db, op.project, op.to_role);
  const fromRole = await resolveCallerRole(db, op.project, op.from_role, actor, op.session_id);
  const nowIso = new Date().toISOString();
  const prefix = op.prefix ?? prefixFromIssueId(op.work_id);
  const { id, sortKey } = await allocateRequestId(db, prefix);
  const expiresAt = op.expires_in !== undefined ? now + op.expires_in : null;
  const bodyText = op.summary ?? `Handoff ${op.work_id} to ${op.to_role}: ${op.next_step}`;

  const req: TeamRequest = {
    id,
    project: op.project,
    kind: 'handoff',
    work_id: op.work_id,
    from_role: fromRole,
    from_actor: actor.id,
    from_session: op.session_id,
    to_role: op.to_role,
    state: 'open',
    body: bodyText,
    next_step: op.next_step,
    evidence: op.evidence ?? null,
    expected_work_version: issue.versions.status,
    accepted_by: null,
    accepted_session: null,
    accepted_at: null,
    resolution: null,
    resolved_by: null,
    resolved_at: null,
    version: 1,
    expires_at: expiresAt,
    created_at: nowIso,
    updated_at: nowIso,
  };

  const workState: TeamWorkState = {
    issue_id: op.work_id,
    summary: truncateBytes(bodyText, teamSummaryLimit),
    next_step: op.next_step,
    evidence: op.evidence ?? null,
    blocker: null,
    updated_at: nowIso,
    updated_by: actor.id,
  };

  const statements: SqlStatement[] = [
    {
      sql: `INSERT INTO team_requests(id, sort_key, project, kind, work_id, from_role, from_actor, from_session, to_role, state, body, next_step, evidence, expected_work_version, accepted_by, accepted_session, accepted_at, resolution, resolved_by, resolved_at, version, expires_at, created_at, updated_at)
            VALUES (?, ?, ?, 'handoff', ?, ?, ?, ?, ?, 'open', ?, ?, ?, ?, NULL, NULL, NULL, NULL, NULL, NULL, 1, ?, ?, ?)`,
      params: [
        id, sortKey, op.project, op.work_id, fromRole, actor.id, op.session_id, op.to_role,
        bodyText, op.next_step, op.evidence ?? null, issue.versions.status, expiresAt, nowIso, nowIso,
      ],
    },
    {
      sql: `INSERT INTO team_work_state(issue_id, summary, next_step, evidence, blocker, updated_at, updated_by)
            VALUES (?, ?, ?, ?, NULL, ?, ?)
            ON CONFLICT(issue_id) DO UPDATE SET
              summary = excluded.summary,
              next_step = excluded.next_step,
              evidence = COALESCE(excluded.evidence, team_work_state.evidence),
              blocker = NULL,
              updated_at = excluded.updated_at,
              updated_by = excluded.updated_by`,
      params: [workState.issue_id, workState.summary, workState.next_step, workState.evidence, nowIso, actor.id],
    },
    {
      sql: `INSERT INTO team_notifications(project, recipient_role, kind, ref_id, work_id, actor, summary, created_at)
            VALUES (?, ?, 'handoff_offered', ?, ?, ?, ?, ?)`,
      params: [op.project, op.to_role, id, op.work_id, actor.id, truncateBytes(`${fromRole ?? actor.id} offered handoff (${id}) for ${op.work_id}: ${firstLine(op.next_step)}`, teamNotificationSummaryLimit), nowIso],
    },
    ...ackStatement(op.project, fromRole, op.ack_seq, nowIso),
  ];

  return commit<TeamHandoffResult>(db, actor, {
    op: 'team_handoff', project: op.project, request_id: op.request_id, payload, role: fromRole, at: nowIso,
    guards: [...guards, ...recipient, issueUnchanged(issue, op.project)], statements, result: { request: req, work_state: workState },
  });
}

const closeHolds = [activeBlockerExists('issues.id'), openItemExists('issues.id', 'close'), liveResourceExists('issues.id')] as const;

/** Names what close would refuse: active prerequisites, open asks or unmet checks, and external resources not verified deleted. */
async function refuseHeldClose(db: SqlExecutor, issueId: string): Promise<void> {
  const [held, live] = await db.batch([
    { sql: `SELECT ${closeHolds[0]} AS blocked, ${closeHolds[2]} AS live FROM issues WHERE id = ?`, params: [issueId] },
    liveResourceNames(issueId),
  ]);
  if (Number(held?.rows[0]?.blocked) === 1) throw new PolylinedbError('dependency_blocked', `Work ${issueId} has active prerequisites`, 409, { id: issueId });
  await refuseOpenItems(db, issueId);
  if (Number(held?.rows[0]?.live) === 1) {
    const names = (live?.rows ?? []).map((row) => `${String(row.kind)}:${String(row.name)}`);
    throw new PolylinedbError('resources_remaining', `Work ${issueId} still has external resources that are not verified deleted: ${liveResourceSummary(names, Number(live?.rows[0]?.total ?? names.length))}. Mark each one verified_deleted, or use close with resources_reason.`, 409);
  }
}

async function executeTeamDone(db: SqlExecutor, op: TeamDoneOp, actor: Actor): Promise<TeamDoneResult> {
  const payload = JSON.stringify({
    project: op.project,
    target: op.target,
    role: op.role ?? null,
    session_id: op.session_id,
    result: op.result ?? null,
    evidence: op.evidence ?? null,
    outcome: op.outcome ?? 'done',
    reason: op.reason ?? null,
    knowledge: op.knowledge ?? null,
  });
  const replayed = await checkReplay<TeamDoneResult>(db, op.project, op.request_id, actor, payload);
  if (replayed !== undefined) return replayed;

  const nowIso = new Date().toISOString();
  const targetKind = classifyTeamTarget(op.target);
  const callerRole = await resolveCallerRole(db, op.project, op.role, actor, op.session_id);

  // 1. Resolve a Request (answer / complete / decline / cancel / return)
  if (targetKind === 'request') {
    const [metaRes, reqRes] = await db.batch([
      { sql: 'SELECT incarnation, CAST(unixepoch() AS INTEGER) AS now FROM memory_store_identity WHERE singleton = 1', params: [] },
      { sql: 'SELECT * FROM team_requests WHERE id = ? AND project = ?', params: [op.target, op.project] },
    ]);
    const reqRow = reqRes?.rows[0];
    if (!reqRow) throw new PolylinedbError('not_found', `Request ${op.target} was not found in project ${op.project}`, 404, { id: op.target, project: op.project });
    const req = teamRequestRow(reqRow);
    const now = Number(metaRes?.rows[0]?.now ?? Math.floor(Date.now() / 1000));
    const incarnation = String(metaRes?.rows[0]?.incarnation ?? '');

    const outcome = op.outcome ?? 'done';
    const action: RequestAction =
      outcome === 'decline' ? 'decline'
        : outcome === 'cancel' ? 'cancel'
        : outcome === 'return' ? 'return'
        : req.kind === 'ask' ? 'answer' : 'complete';

    const decision = decideRequestTransition(req, action, { actor, role: callerRole, session_id: op.session_id }, now);
    if (!decision.accepted) {
      throw new PolylinedbError(decision.reason, `Cannot ${action} request ${req.id}: ${decision.reason}`, 409, {
        id: req.id,
        state: effectiveRequestState(req, now),
        action,
      });
    }

    const resolutionText = op.result ?? op.reason ?? op.evidence ?? action;
    const notifKind: TeamNotificationKind =
      action === 'answer' ? 'request_answered'
        : action === 'decline' ? 'request_declined'
        : action === 'cancel' ? 'request_cancelled'
        : action === 'return' ? 'request_returned'
        : 'work_done';
    const notifyRole = action === 'cancel' ? req.to_role : (req.from_role ?? req.to_role);

    const guards: SqlStatement[] = [requestUnchanged(req)];
    const statements: SqlStatement[] = [
      ...ackStatement(op.project, callerRole, op.ack_seq, nowIso),
    ];

    if (!decision.noop) {
      statements.push(
        {
          sql: `UPDATE team_requests SET state = ?, resolution = ?, resolved_by = ?, resolved_at = ?, version = version + 1, updated_at = ?
                WHERE id = ? AND version = ?`,
          params: [decision.next_state, resolutionText, actor.id, nowIso, nowIso, req.id, req.version],
        },
        {
          sql: `INSERT INTO team_notifications(project, recipient_role, kind, ref_id, work_id, actor, summary, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          params: [op.project, notifyRole, notifKind, req.id, req.work_id, actor.id, truncateBytes(`${callerRole ?? actor.id} ${decision.next_state} ${req.id}: ${firstLine(resolutionText)}`, teamNotificationSummaryLimit), nowIso],
        },
      );

      // A returned handoff undoes its acceptance: the acceptor's lease ends, and the work is open under the sender's role again, so
      // the sender or whoever replaces it finds the work by role. An acceptor whose lease ran out returns the work the same way.
      // Work that a third session took since then stays as it is.
      if (action === 'return' && req.kind === 'handoff') {
        const [issueRes, claimRes] = await db.batch([
          { sql: 'SELECT * FROM issues WHERE id = ? AND project = ?', params: [req.work_id, op.project] },
          { sql: 'SELECT * FROM issue_claims WHERE issue_id = ?', params: [req.work_id] },
        ]);
        const issue = issueRes?.rows[0] ? issueRow(issueRes.rows[0]) : null;
        const curClaim = claimRes?.rows[0] ? claimRow(claimRes.rows[0]) : null;
        const active = claimState(curClaim, incarnation, now) === 'active';
        const own = active && curClaim !== null && curClaim.actor === actor.id && curClaim.session_id === op.session_id;
        if (issue !== null && issue.status !== 'closed' && (own || !active)) {
          guards.push(storeUnchanged(incarnation), issueUnchanged(issue, op.project), claimUnchanged(req.work_id, curClaim, active));
          const labels = req.from_role !== null && issue.labels.includes(`role:${req.to_role}`)
            ? [...new Set([...issue.labels.filter((label) => label !== `role:${req.to_role}`), `role:${req.from_role}`])].sort()
            : issue.labels;
          if (own && curClaim !== null) {
            const relId = crypto.randomUUID();
            const relPayload = canonicalClaimPayload({
              op: 'claim_release',
              claim_proof: { issue_id: req.work_id, incarnation, session_id: curClaim.session_id, generation: curClaim.generation },
              expected_revision: curClaim.revision,
              request_id: relId,
            });
            statements.push(
              {
                sql: `UPDATE issue_claims SET released_at = ?, changed_at = ?, revision = revision + 1 WHERE issue_id = ? AND session_id = ? AND released_at IS NULL`,
                params: [now, now, req.work_id, op.session_id],
              },
              {
                sql: `INSERT INTO claim_requests(request_id, actor, payload, issue_id, incarnation, session_id, agent_label, generation, revision, acquired_at, changed_at, expires_at, released_at, created_at, outcome)
                      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'released')`,
                params: [
                  relId, curClaim.actor, relPayload,
                  req.work_id, incarnation, curClaim.session_id, curClaim.agent_label,
                  curClaim.generation, curClaim.revision + 1, curClaim.acquired_at, now, curClaim.expires_at, now, now,
                ],
              },
            );
          }
          const reopened = issue.status === 'in_progress';
          const relabeled = labels !== issue.labels;
          if (reopened || relabeled) statements.push({
            sql: `UPDATE issues SET status = ?, status_v = ?, labels_json = ?, labels_v = ?, updated_at = ?, updated_by = ? WHERE id = ?`,
            params: [
              reopened ? 'open' : issue.status, issue.versions.status + (reopened ? 1 : 0),
              JSON.stringify(labels), issue.versions.labels + (relabeled ? 1 : 0), nowIso, actor.id, req.work_id,
            ],
          });
        }
      }
    }

    const updatedReq: TeamRequest = decision.noop
      ? req
      : {
          ...req,
          state: decision.next_state,
          resolution: resolutionText,
          resolved_by: actor.id,
          resolved_at: nowIso,
          version: req.version + 1,
          updated_at: nowIso,
        };
    return commit<TeamDoneResult>(db, actor, {
      op: 'team_done', project: op.project, request_id: op.request_id, payload, role: callerRole, at: nowIso,
      guards, statements, result: { completed: 'request', target: req.id, request: updatedReq },
    });
  }

  // 2. Complete a Work issue: record evidence/result, close issue (never closing parent epic/goal), release lease, notify handoff senders.
  if (op.outcome !== undefined && op.outcome !== 'done') {
    throw new PolylinedbError('invalid_input', `${op.outcome} resolves a request, not a work issue; name the request ID`, 400, { field: 'outcome' });
  }
  const { issue, claim, incarnation, now, guards } = await assertWorkOwnership(db, op.project, op.target, actor, op.session_id);
  if (issue.status === 'closed') throw new PolylinedbError('conflict', `Work ${issue.id} is already closed`, 409, { id: issue.id });
  await refuseHeldClose(db, issue.id);
  const [acceptedHandoffsRes] = await db.batch([
    { sql: `SELECT * FROM team_requests WHERE project = ? AND work_id = ? AND kind = 'handoff' AND state = 'accepted'`, params: [op.project, issue.id] },
  ]);
  const acceptedHandoffs = (acceptedHandoffsRes?.rows ?? []).map(teamRequestRow);

  const summaryText = op.result ?? op.evidence ?? 'Completed';
  const statements: SqlStatement[] = [
    {
      sql: `UPDATE issues SET status = 'closed', status_v = status_v + 1, closed_at = ?, closed_by = ?, updated_at = ?, updated_by = ?
            WHERE id = ?`,
      params: [nowIso, actor.id, nowIso, actor.id, issue.id],
    },
    {
      sql: `INSERT INTO team_work_state(issue_id, summary, next_step, evidence, blocker, updated_at, updated_by)
            VALUES (?, ?, NULL, ?, NULL, ?, ?)
            ON CONFLICT(issue_id) DO UPDATE SET
              summary = excluded.summary,
              next_step = NULL,
              evidence = COALESCE(excluded.evidence, team_work_state.evidence),
              blocker = NULL,
              updated_at = excluded.updated_at,
              updated_by = excluded.updated_by`,
      params: [issue.id, truncateBytes(summaryText, teamSummaryLimit), op.evidence ?? op.result ?? null, nowIso, actor.id],
    },
    {
      sql: 'INSERT INTO comments(id, issue_id, body, created_at, created_by) VALUES (?, ?, ?, ?, ?)',
      params: [
        crypto.randomUUID(),
        issue.id,
        [op.result, op.evidence ? `Evidence: ${op.evidence}` : undefined].filter(Boolean).join('\n') || 'Completed',
        nowIso,
        actor.id,
      ],
    },
    ...ackStatement(op.project, callerRole, op.ack_seq, nowIso),
  ];

  let released = false;
  if (claim !== null && claimState(claim, incarnation, now) === 'active') {
    released = true;
    const relId = crypto.randomUUID();
    const relPayload = canonicalClaimPayload({
      op: 'claim_release',
      claim_proof: { issue_id: issue.id, incarnation, session_id: claim.session_id, generation: claim.generation },
      expected_revision: claim.revision,
      request_id: relId,
    });
    statements.push(
      {
        sql: `UPDATE issue_claims SET released_at = ?, changed_at = ?, revision = revision + 1
              WHERE issue_id = ? AND session_id = ? AND released_at IS NULL`,
        params: [now, now, issue.id, op.session_id],
      },
      {
        sql: `INSERT INTO claim_requests(request_id, actor, payload, issue_id, incarnation, session_id, agent_label, generation, revision, acquired_at, changed_at, expires_at, released_at, created_at, outcome)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'released')`,
        params: [
          relId, claim.actor, relPayload, issue.id, incarnation, claim.session_id, claim.agent_label,
          claim.generation, claim.revision + 1, claim.acquired_at, now, claim.expires_at, now, now,
        ],
      },
    );
  }

  for (const h of acceptedHandoffs) {
    statements.push(
      {
        sql: `UPDATE team_requests SET state = 'completed', resolution = ?, resolved_by = ?, resolved_at = ?, version = version + 1, updated_at = ?
              WHERE id = ? AND state = 'accepted'`,
        params: [summaryText, actor.id, nowIso, nowIso, h.id],
      },
    );
    if (h.from_role !== null) {
      statements.push({
        sql: `INSERT INTO team_notifications(project, recipient_role, kind, ref_id, work_id, actor, summary, created_at)
              VALUES (?, ?, 'work_done', ?, ?, ?, ?, ?)`,
        params: [op.project, h.from_role, h.id, issue.id, actor.id, truncateBytes(`${callerRole ?? actor.id} completed ${issue.id}: ${firstLine(summaryText)}`, teamNotificationSummaryLimit), nowIso],
      });
    }
  }

  let createdKnowledge: TeamKnowledge | undefined;
  if (op.knowledge !== undefined) {
    if (op.knowledge.supersedes_id !== undefined) {
      await requireKnowledge(db, op.project, op.knowledge.supersedes_id);
      statements.push({
        sql: `UPDATE team_knowledge SET status = 'superseded', updated_at = ?, updated_by = ? WHERE id = ? AND project = ?`,
        params: [nowIso, actor.id, op.knowledge.supersedes_id, op.project],
      });
    }
    const prefix = op.prefix ?? prefixFromIssueId(issue.id);
    const { id: kid, sortKey } = await allocateKnowledgeId(db, prefix);
    createdKnowledge = {
      id: kid,
      project: op.project,
      work_id: issue.id,
      kind: op.knowledge.kind,
      status: 'active',
      supersedes_id: op.knowledge.supersedes_id ?? null,
      summary: op.knowledge.summary,
      reason: op.knowledge.reason ?? null,
      source_ref: op.knowledge.source_ref ?? null,
      created_at: nowIso,
      created_by: actor.id,
      updated_at: nowIso,
      updated_by: actor.id,
    };
    statements.push({
      sql: `INSERT INTO team_knowledge(id, sort_key, project, work_id, kind, status, supersedes_id, summary, reason, source_ref, created_at, created_by, updated_at, updated_by)
            VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?, ?, ?, ?)`,
      params: [
        createdKnowledge.id, sortKey, op.project, issue.id, createdKnowledge.kind,
        createdKnowledge.supersedes_id, createdKnowledge.summary, createdKnowledge.reason, createdKnowledge.source_ref,
        nowIso, actor.id, nowIso, actor.id,
      ],
    });
  }

  return commit<TeamDoneResult>(db, actor, {
    op: 'team_done', project: op.project, request_id: op.request_id, payload, role: callerRole, at: nowIso,
    guards: [
      ...guards, issueUnchanged(issue, op.project),
      ...closeHolds.map((hold) => ({ sql: `NOT EXISTS(SELECT 1 FROM issues WHERE id = ? AND ${hold})`, params: [issue.id] })),
    ],
    statements,
    result: {
      completed: 'work',
      target: issue.id,
      work: { id: issue.id, status: 'closed', released },
      ...(createdKnowledge ? { knowledge: createdKnowledge } : {}),
    },
  });
}

const maxAttempts = 5;

/** Tells the writer at once that others cannot follow what it cited. The receipt leaves the mark out, because a cited record can appear or go. */
async function withUnreadable(db: SqlExecutor, project: string, result: TeamResult): Promise<TeamResult> {
  if ('team_context' in result) return result;
  const marked: Record<string, unknown> = { ...result };
  for (const key of ['request', 'work_state', 'knowledge']) {
    const row = marked[key];
    if (typeof row === 'object' && row !== null) [marked[key]] = await markUnreadable(db, project, [row]);
  }
  return marked as TeamResult;
}

/** A cursor past the newest notification would hide every later one, as one kept from before a restore does. */
async function requireKnownSeq(db: SqlExecutor, operation: TeamOperation): Promise<void> {
  const [field, value] = operation.op === 'team_context' ? ['since_seq', operation.since_seq] as const : ['ack_seq', operation.ack_seq] as const;
  if (value === undefined) return;
  const [newest] = await db.batch([{ sql: 'SELECT COALESCE(MAX(seq), 0) AS seq FROM team_notifications WHERE project = ?', params: [operation.project] }]);
  const latest_seq = Number(newest?.rows[0]?.seq ?? 0);
  if (value > latest_seq) throw new PolylinedbError('invalid_input', `${field} is past the newest notification; read pd context again`, 400, { field, latest_seq });
}

/** A lost race rolled everything back, so the operation reads again and either succeeds or names what changed. */
export async function executeTeamOperation(db: SqlExecutor, operation: TeamOperation, actor: Actor): Promise<TeamResult> {
  await requireKnownSeq(db, operation);
  for (let attempt = 1; ; attempt += 1) {
    try { return await withUnreadable(db, operation.project, await attemptTeamOperation(db, operation, actor)); }
    catch (error) {
      if (!lostRace(error)) throw error;
      if (attempt === maxAttempts) throw new PolylinedbError('conflict', 'The records kept changing during the operation; read pd context and try again', 409);
    }
  }
}

function attemptTeamOperation(db: SqlExecutor, operation: TeamOperation, actor: Actor): Promise<TeamResult> {
  switch (operation.op) {
    case 'team_context': return executeTeamContext(db, operation, actor);
    case 'team_start': return executeTeamStart(db, operation, actor);
    case 'team_update': return executeTeamUpdate(db, operation, actor);
    case 'team_ask': return executeTeamAsk(db, operation, actor);
    case 'team_handoff': return executeTeamHandoff(db, operation, actor);
    case 'team_done': return executeTeamDone(db, operation, actor);
  }
}
