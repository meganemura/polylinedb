// Owns the roles, role_requests, and role_holds DDL, and the vocabulary the DDL and the parser share.
// The operations and the team summary live in roles.ts; the schema assembles these statements.
// Roles are not issues, so nothing here writes the change feed: change_events keys on an issue.

/** What a holder says it is doing. stopped says the hold is not working; the team board reads it worst first. */
export const holdReportKinds = ['working', 'waiting', 'idle', 'stopped'] as const;
export type HoldReportKind = typeof holdReportKinds[number];
/** A slug is stable and short, so a label, a path segment, and a CLI word can all carry it unescaped. */
export const slugPattern = /^[a-z][a-z0-9-]{0,31}$/;
/** The label that puts an issue under a role. Ownership is a label, not a relation; see docs/adr/0028-roles.md. */
export const roleLabel = (slug: string): string => `role:${slug}`;
/** The report text and the waiting line are each one short line, so a board row never wraps. */
export const reportLineLimit = 200;
export const charterLimit = 16384;
export const titleLimit = 256;
export const endReasonLimit = 1024;
/** A wake time is a declared future instant, at most this far ahead, so a stale hold cannot park itself forever. */
export const wakeHorizonSeconds = 30 * 24 * 60 * 60;

const sqlEnum = (values: readonly string[]) => values.map(value => `'${value}'`).join(',');
// The slug rule, as SQL: a lowercase letter first, then letters, digits, and hyphens, at most 32 characters.
// Every allowed character is ASCII, so the character length is the byte length.
const slugCheck = (column: string) => `length(${column}) BETWEEN 1 AND 32 AND ${column} GLOB '[a-z]*' AND NOT ${column} GLOB '*[^a-z0-9-]*'`;
const bounded = (column: string, bytes: number) => `length(${column}) > 0 AND length(CAST(${column} AS BLOB)) <= ${bytes}`;

export const ROLE_STATEMENTS = [
  // A role keeps a standing goal while its holder changes. reports_to names a slug of the same project that need not
  // exist yet, so a team can be written top down or bottom up; it is a slug, never a cycle check.
  `CREATE TABLE roles (
    project TEXT NOT NULL CHECK(length(project) > 0),
    slug TEXT NOT NULL CHECK(${slugCheck('slug')}),
    title TEXT NOT NULL CHECK(${bounded('title', 256)}),
    charter TEXT NOT NULL CHECK(${bounded('charter', 16384)}),
    reports_to TEXT CHECK(reports_to IS NULL OR (${slugCheck('reports_to')} AND reports_to <> slug)),
    version INTEGER NOT NULL CHECK(typeof(version) = 'integer' AND version BETWEEN 1 AND 9007199254740991),
    created_at TEXT NOT NULL CHECK(length(created_at) > 0),
    created_by TEXT NOT NULL CHECK(length(created_by) > 0),
    updated_at TEXT NOT NULL CHECK(length(updated_at) > 0),
    updated_by TEXT NOT NULL CHECK(length(updated_by) > 0),
    PRIMARY KEY(project, slug)
  )`,
  // The receipt makes one creation idempotent. It keeps the project the role was created in, which a rename may move,
  // so a replay is checked against its own payload and actor, as a memory creation is.
  `CREATE TABLE role_requests (
    request_id TEXT PRIMARY KEY NOT NULL CHECK(length(request_id) = 36),
    actor TEXT NOT NULL CHECK(length(actor) > 0),
    payload TEXT NOT NULL CHECK(json_valid(payload)),
    project TEXT NOT NULL CHECK(length(project) > 0),
    slug TEXT NOT NULL CHECK(${slugCheck('slug')})
  )`,
  // A hold is never deleted: the table is the holder history. hold_id is the request UUID of the role_hold call that
  // opened it, so a replay of that call finds its own hold. The newest report replaces the one before it, as a claim
  // report does, so a holder says what it is doing without growing a thread.
  `CREATE TABLE role_holds (
    hold_id TEXT PRIMARY KEY NOT NULL CHECK(length(hold_id) = 36),
    project TEXT NOT NULL CHECK(length(project) > 0),
    slug TEXT NOT NULL CHECK(${slugCheck('slug')}),
    actor TEXT NOT NULL CHECK(${bounded('actor', 256)}),
    agent_label TEXT CHECK(agent_label IS NULL OR ${bounded('agent_label', 64)}),
    session_id TEXT NOT NULL CHECK(length(session_id) = 36),
    started_at TEXT NOT NULL CHECK(length(started_at) > 0),
    ended_at TEXT,
    end_reason TEXT,
    payload TEXT NOT NULL CHECK(json_valid(payload)),
    report_kind TEXT CHECK(report_kind IS NULL OR report_kind IN (${sqlEnum(holdReportKinds)})),
    report_text TEXT CHECK(report_text IS NULL OR ${bounded('report_text', 200)}),
    waiting_on TEXT CHECK(waiting_on IS NULL OR ${bounded('waiting_on', 200)}),
    next_wake_at INTEGER CHECK(next_wake_at IS NULL OR (typeof(next_wake_at) = 'integer' AND next_wake_at > 0)),
    reported_at INTEGER CHECK(reported_at IS NULL OR (typeof(reported_at) = 'integer' AND reported_at >= 0)),
    FOREIGN KEY(project, slug) REFERENCES roles(project, slug),
    CONSTRAINT role_hold_end CHECK((ended_at IS NULL AND end_reason IS NULL)
      OR (length(ended_at) > 0 AND ${bounded('end_reason', 1024)})),
    CONSTRAINT role_hold_report CHECK((report_kind IS NULL AND report_text IS NULL AND waiting_on IS NULL AND next_wake_at IS NULL AND reported_at IS NULL)
      OR (report_kind IS NOT NULL AND report_text IS NOT NULL AND reported_at IS NOT NULL))
  )`,
  // One open hold per role. Holding a role and claiming an issue stay separate, so this index is the only exclusion.
  'CREATE UNIQUE INDEX role_holds_open ON role_holds(project, slug) WHERE ended_at IS NULL',
  'CREATE INDEX role_holds_history ON role_holds(project, slug, started_at, hold_id)',
  // A role keeps its place: only its title, charter, and reports_to change. A project rename moves the rows with
  // INSERT, DELETE, and REPLACE, which fire no update trigger, so the rename is the one way a row changes project.
  `CREATE TRIGGER roles_fixed_identity BEFORE UPDATE OF project,slug ON roles
    WHEN NEW.project <> OLD.project OR NEW.slug <> OLD.slug
    BEGIN SELECT RAISE(ABORT,'role_identity_immutable'); END`,
  `CREATE TRIGGER role_holds_fixed_identity BEFORE UPDATE OF hold_id,project,slug,actor,session_id,started_at ON role_holds
    WHEN NEW.hold_id <> OLD.hold_id OR NEW.project <> OLD.project OR NEW.slug <> OLD.slug
      OR NEW.actor <> OLD.actor OR NEW.session_id <> OLD.session_id OR NEW.started_at <> OLD.started_at
    BEGIN SELECT RAISE(ABORT,'role_hold_immutable'); END`,
  // An ended hold is history: its last report stays as it was when the hold ended.
  `CREATE TRIGGER role_holds_ended_final BEFORE UPDATE ON role_holds
    WHEN OLD.ended_at IS NOT NULL
    BEGIN SELECT RAISE(ABORT,'role_hold_ended'); END`,
];
