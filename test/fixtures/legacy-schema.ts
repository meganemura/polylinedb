// Holds records in an older schema: current operations as an earlier release issued them, and schema 6, 7, 8, 9, 10, 11, 12, 13, 14 or 15 stores made from a current one.
import type { DatabaseSync } from 'node:sqlite';
import { CHANGE_KIND_REBUILD_STATEMENTS, CHANGE_STATEMENTS, ITEM_KIND_REBUILD_STATEMENTS, STAR_KIND_REBUILD_STATEMENTS } from '../../src/records/store/changes-sql.ts';
import { SCHEMA_V9_ADDITIONS } from '../../src/records/persistence/schema.ts';
import { SCHEMA_V8_STATEMENTS } from '../../src/records/persistence/schema-v8.ts';
import { SCHEMA_V9_STATEMENTS } from '../../src/records/persistence/schema-v9.ts';
import { SCHEMA_V10_STATEMENTS } from '../../src/records/persistence/schema-v10.ts';
import { SCHEMA_V11_STATEMENTS } from '../../src/records/persistence/schema-v11.ts';
import { SCHEMA_V12_STATEMENTS } from '../../src/records/persistence/schema-v12.ts';
import type { SqlExecutor } from '../../src/records/persistence/persistence.ts';

/** Writes a comment as a release before posts did, so it runs on a schema that lacks the edit or post columns; recorded writes its event as a comment operation would. */
export async function legacyComment(db: SqlExecutor, comment: { issue_id: string; body: string; actor: string; recorded?: boolean }): Promise<string> {
  const id = crypto.randomUUID();
  const insert = { sql: 'INSERT INTO comments(id,issue_id,body,created_at,created_by) VALUES (?,?,?,?,?)', params: [id, comment.issue_id, comment.body, new Date().toISOString(), comment.actor] };
  await db.batch(comment.recorded === false ? [insert]
    : [{ sql: 'INSERT INTO change_writer(singleton,actor) VALUES (1,?)', params: [comment.actor] }, insert, { sql: 'DELETE FROM change_writer', params: [] }]);
  return id;
}

/** Sets a priority as a release before asks did: the current update reads the item table, which an older schema lacks. It records the same `updated` event. */
export async function legacyPriority(db: SqlExecutor, change: { id: string; priority: number; actor: string }): Promise<void> {
  await db.batch([{ sql: 'INSERT INTO change_writer(singleton,actor) VALUES (1,?)', params: [change.actor] },
    { sql: 'UPDATE issues SET priority=?, priority_v=priority_v+1, updated_at=?, updated_by=? WHERE id=?', params: [change.priority, new Date().toISOString(), change.actor, change.id] },
    { sql: 'DELETE FROM change_writer', params: [] }]);
}

export function withoutChangeWriter(db: SqlExecutor): SqlExecutor {
  return {
    reads: db.reads,
    async batch(statements) {
      const writer = statements.map(statement => /\bchange_writer\b/.test(statement.sql));
      const results = await db.batch(statements.filter((_, index) => !writer[index]));
      let next = 0;
      return writer.map(skipped => skipped ? { rows: [] } : results[next++] ?? { rows: [] });
    },
  };
}

const feedTriggers = (statements: readonly string[]) => {
  const name = (sql: string) => /^CREATE TRIGGER (\w+)/.exec(sql)?.[1] ?? '';
  return statements.filter((sql, index) => sql.startsWith('CREATE TRIGGER ') && /\bchange_events\b/.test(sql) && !statements.slice(index + 1).some(later => name(later) === name(sql)));
};

// Schema 17 added team coordination tables, so the downgrade drops them and returns to schema 16.
export function downgradeToSchema16(database: DatabaseSync): void {
  database.exec('BEGIN; DROP INDEX team_notifications_recipient; DROP INDEX team_knowledge_work; DROP INDEX team_knowledge_project; DROP INDEX team_requests_sender; DROP INDEX team_requests_work; DROP INDEX team_requests_recipient; DROP TABLE team_op_receipts; DROP TABLE team_read_cursors; DROP TABLE team_notifications; DROP TABLE team_knowledge; DROP TABLE team_knowledge_counters; DROP TABLE team_requests; DROP TABLE team_request_counters; DROP TABLE team_work_state; UPDATE schema_version SET version = 16; COMMIT');
}

// Schema 16 added the roles and their holder history, so the downgrade drops them with their index and triggers.
export function downgradeToSchema15(database: DatabaseSync): void {
  downgradeToSchema16(database);
  database.exec('BEGIN; DROP TRIGGER role_holds_ended_final; DROP TRIGGER role_holds_fixed_identity; DROP TRIGGER roles_fixed_identity; DROP INDEX role_holds_history; DROP INDEX role_holds_open; DROP TABLE role_holds; DROP TABLE role_requests; DROP TABLE roles; UPDATE schema_version SET version = 15; COMMIT');
}

// Schema 15 added the links a rename leaves, so the downgrade drops them with their guards.
export function downgradeToSchema14(database: DatabaseSync): void {
  downgradeToSchema15(database);
  database.exec('BEGIN; DROP TRIGGER issues_key_distinct; DROP TRIGGER issue_keys_distinct; DROP TABLE issue_keys; DROP TABLE project_moves; UPDATE schema_version SET version = 14; COMMIT');
}

export function downgradeToSchema13(database: DatabaseSync): void {
  downgradeToSchema14(database);
  database.exec('BEGIN; DROP INDEX claim_requests_issue; DROP INDEX issues_project; UPDATE schema_version SET version = 13; COMMIT');
}

// Schema 13 added discovery links and rebuilt change_events for claim reports, so the downgrade drops the links, the report trigger, and every report event, then runs the schema 12 rebuild and recreates the schema 12 triggers that name the table.
export function downgradeToSchema12(database: DatabaseSync): void {
  downgradeToSchema13(database);
  const triggers = feedTriggers(SCHEMA_V12_STATEMENTS);
  if (triggers.length === 0) throw new Error('Schema 12 has no change feed triggers');
  database.exec("BEGIN; DROP TABLE issue_discoveries; DROP TRIGGER claim_requests_change_report; DELETE FROM change_events WHERE kind = 'claim_reported'");
  for (const sql of triggers) database.exec(`DROP TRIGGER ${/^CREATE TRIGGER (\w+)/.exec(sql)?.[1] ?? ''}`);
  for (const sql of ITEM_KIND_REBUILD_STATEMENTS) database.exec(sql);
  for (const sql of triggers) database.exec(sql);
  database.exec('UPDATE schema_version SET version = 12; COMMIT');
}

// Schema 12 rebuilt change_events for the item kinds, so the downgrade drops the items and every item event, then runs the schema 11 rebuild and recreates the schema 11 triggers that name the table.
export function downgradeToSchema11(database: DatabaseSync): void {
  downgradeToSchema12(database);
  const triggers = feedTriggers(SCHEMA_V11_STATEMENTS);
  if (triggers.length === 0) throw new Error('Schema 11 has no change feed triggers');
  database.exec("BEGIN; DROP TRIGGER issue_items_change_insert; DROP TRIGGER issue_items_change_update; DROP TABLE issue_items; DELETE FROM change_events WHERE kind IN ('asked','answered')");
  for (const sql of triggers) database.exec(`DROP TRIGGER ${/^CREATE TRIGGER (\w+)/.exec(sql)?.[1] ?? ''}`);
  for (const sql of STAR_KIND_REBUILD_STATEMENTS) database.exec(sql);
  for (const sql of triggers) database.exec(sql);
  database.exec('UPDATE schema_version SET version = 11; COMMIT');
}

// Schema 11 rebuilt change_events for the star kinds, so the downgrade drops the stars and every star event, then runs the schema 10 rebuild and recreates the schema 10 triggers that name the table.
export function downgradeToSchema10(database: DatabaseSync): void {
  downgradeToSchema11(database);
  const name = (sql: string) => /^CREATE TRIGGER (\w+)/.exec(sql)?.[1] ?? '';
  const triggers = SCHEMA_V10_STATEMENTS.filter((sql, index) => sql.startsWith('CREATE TRIGGER ') && /\bchange_events\b/.test(sql)
    && !SCHEMA_V10_STATEMENTS.slice(index + 1).some(later => name(later) === name(sql)));
  if (triggers.length === 0) throw new Error('Schema 10 has no change feed triggers');
  database.exec("BEGIN; DROP TRIGGER stars_change_insert; DROP TRIGGER stars_change_delete; DROP TABLE stars; DELETE FROM change_events WHERE kind IN ('starred','unstarred')");
  for (const sql of triggers) database.exec(`DROP TRIGGER ${name(sql)}`);
  for (const sql of CHANGE_KIND_REBUILD_STATEMENTS) database.exec(sql);
  for (const sql of triggers) database.exec(sql);
  database.exec('DROP TRIGGER comments_reply_on_issue; DROP INDEX comments_posts; ALTER TABLE comments DROP COLUMN reply_to; ALTER TABLE comments DROP COLUMN via; ALTER TABLE comments DROP COLUMN handle; UPDATE schema_version SET version = 10; COMMIT');
}

// Schema 10 rebuilt change_events, so the downgrade runs the schema 9 statements of that table and of every trigger that names it, keeping each event row.
export function downgradeToSchema9(database: DatabaseSync): void {
  downgradeToSchema10(database);
  const named = (prefix: string) => SCHEMA_V9_STATEMENTS.filter(sql => sql.startsWith(prefix));
  const table = [...named('CREATE TABLE change_events '), ...named('ALTER TABLE change_events ')];
  const triggers = named('CREATE TRIGGER ').filter(sql => /\bchange_events\b/.test(sql));
  if (table.length !== 2 || triggers.length === 0) throw new Error('Schema 9 has no change feed statements');
  database.exec('BEGIN; DROP TRIGGER comments_change_update');
  for (const sql of triggers) database.exec(`DROP TRIGGER IF EXISTS ${/^CREATE TRIGGER (\w+)/.exec(sql)?.[1] ?? ''}`);
  database.exec('CREATE TEMP TABLE kept_events AS SELECT * FROM change_events; DROP TABLE change_events');
  for (const sql of table) database.exec(sql);
  database.exec('INSERT INTO change_events SELECT * FROM kept_events; DROP TABLE kept_events');
  for (const sql of triggers) database.exec(sql);
  database.exec('ALTER TABLE comments DROP COLUMN updated_by; ALTER TABLE comments DROP COLUMN updated_at; ALTER TABLE comments DROP COLUMN version; UPDATE schema_version SET version = 9; COMMIT');
}

// Schema 9 replaced the prerequisite cycle trigger, so the downgrade restores the schema 8 text of it.
export function downgradeToSchema8(database: DatabaseSync): void {
  downgradeToSchema9(database);
  const order = { TRIGGER: 0, INDEX: 1, TABLE: 2 } as const;
  const objects = SCHEMA_V9_ADDITIONS.flatMap(sql => {
    const match = /^CREATE (TABLE|TRIGGER|INDEX) (\w+)/.exec(sql);
    return match?.[1] && match[2] ? [{ type: match[1] as keyof typeof order, name: match[2] }] : [];
  }).sort((a, b) => order[a.type] - order[b.type]);
  const acyclic = SCHEMA_V8_STATEMENTS.find(sql => sql.startsWith('CREATE TRIGGER dependencies_acyclic'));
  if (!acyclic) throw new Error('Schema 8 has no prerequisite cycle trigger');
  database.exec('BEGIN');
  for (const { type, name } of objects) database.exec(`DROP ${type} IF EXISTS ${name}`);
  database.exec(acyclic);
  database.exec('ALTER TABLE change_events DROP COLUMN relation; UPDATE schema_version SET version = 8; COMMIT');
}

// The closure check belongs to closed_by, so dropping closed_by first leaves closed_at unreferenced.
export function downgradeToSchema7(database: DatabaseSync): void {
  downgradeToSchema8(database);
  database.exec('BEGIN; ALTER TABLE issues DROP COLUMN closed_by; ALTER TABLE issues DROP COLUMN closed_at; UPDATE schema_version SET version = 7; COMMIT');
}

export function downgradeToSchema6(database: DatabaseSync): void {
  downgradeToSchema7(database);
  const objects = CHANGE_STATEMENTS.map(sql => /^CREATE (TABLE|TRIGGER) (\w+)/.exec(sql)).map(match => {
    if (!match?.[1] || !match[2]) throw new Error('Unexpected change feed statement');
    return { type: match[1], name: match[2] };
  });
  database.exec('BEGIN');
  for (const { type, name } of [...objects].sort((a, b) => a.type === b.type ? 0 : a.type === 'TRIGGER' ? -1 : 1)) database.exec(`DROP ${type} ${name}`);
  database.exec('UPDATE schema_version SET version = 6; COMMIT');
}
