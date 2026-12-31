// Shared working agreements are advisory. Only the current leader's own session edits a scope.
import type { SqlExecutor } from '../store/sql.ts';
import { PolylinedbError } from '../store/errors.ts';

type DB = Pick<SqlExecutor,'batch'>;
type Principal = { actor: string; session: string };
export type PracticeEdit = {
  scope?: string; slot?: number; practice?: string; source?: string; decided_on?: string; remove?: boolean;
};

export async function editPractice(db: DB, project: string, who: Principal, role: string, edit: PracticeEdit) {
  const { scope, slot, practice, source, decided_on, remove } = edit;
  const date = new Date(String(decided_on));
  if (!scope || !slot || slot > 7 || (remove
    ? practice || source || decided_on
    : !practice || !source || !decided_on || !Number.isFinite(date.getTime()) || date.toISOString().slice(0,10) !== decided_on))
    throw new PolylinedbError('invalid_input','Supply a scope, slot 1–7 and either a practice with source and date or remove=true.');
  const allowed = `EXISTS (SELECT 1 FROM board_leads l JOIN board_members m
    ON m.project=l.project AND m.role=l.role AND m.agent=l.leader
    WHERE l.project=? AND l.role=? AND m.actor=? AND m.session_id=? AND (?!='project' OR l.parent IS NULL))`;
  const target = [project,role,scope,slot];
  const authority = [project,role,who.actor,who.session,scope];
  const [result] = await db.batch([remove ? {
    sql: `DELETE FROM role_practices WHERE project=? AND role=? AND scope=? AND slot=? AND ${allowed} RETURNING revision`,
    params: [...target,...authority],
  } : {
    sql: `INSERT INTO role_practices(project,role,scope,slot,practice,source,decided_on,revision)
      SELECT ?,?,?,?,?,?,?,? WHERE ${allowed}
      ON CONFLICT(project,role,scope,slot) DO UPDATE SET
        revision=CASE WHEN (practice,source,decided_on)=(excluded.practice,excluded.source,excluded.decided_on)
          THEN revision ELSE excluded.revision END,
        practice=excluded.practice,source=excluded.source,decided_on=excluded.decided_on RETURNING revision`,
    params: [...target,practice!,source!,decided_on!,crypto.randomUUID(),...authority],
  }]);
  if (!result.rows.length) throw new PolylinedbError('board_conflict','Check the current leader session, scope and slot.',409);
  return { role, scope, slot, removed: Boolean(remove), revision: result.rows[0].revision };
}

// Resolve ancestry on each read so a transfer or a change of leader needs no cache invalidation.
export async function practiceRows(db: DB, project: string, who?: Principal) {
  const [result] = await db.batch([{
    sql: `WITH RECURSIVE path(target,role,depth) AS (
        ${who ? `SELECT role,role,0 FROM board_members WHERE project=? AND actor=? AND session_id=?
          UNION SELECT NULL,r.role,0 FROM board_roles r WHERE r.project=? AND r.parent IS NULL
            AND EXISTS (SELECT 1 FROM agent_sessions s JOIN agent_tags a USING(project,name)
              WHERE s.project=r.project AND s.actor=? AND s.session_id=?
              AND NOT EXISTS (SELECT 1 FROM retired_agents WHERE agent=a.id))`
          : 'SELECT role,role,0 FROM board_roles WHERE project=?'}
        UNION SELECT path.target,r.parent,path.depth+1 FROM path JOIN board_roles r ON r.project=? AND r.role=path.role
          WHERE r.parent IS NOT NULL
      )
      SELECT path.target,p.role,p.scope,p.slot,p.practice,p.source,p.decided_on,p.revision
      FROM path JOIN role_practices p ON p.project=? AND p.role=path.role
      WHERE p.scope='project' OR (path.target IS NOT NULL AND (p.scope='department' OR p.role=path.target))
      ORDER BY CASE p.scope WHEN 'project' THEN 0 WHEN 'department' THEN 1 ELSE 2 END,
        path.depth DESC,p.role,p.slot`,
    params: who ? [project,who.actor,who.session,project,who.actor,who.session,project,project] : [project,project,project],
  }]);
  return result.rows;
}

export async function practiceContext(db: DB, project: string, who: Principal, known: string[] = []) {
  const rows = await practiceRows(db,project,who);
  const entries = new Map(rows.map(({target: _,...row}) => [String(row.revision),row]));
  const seen = new Set(known);
  const practices = [...entries].filter(([key]) => !seen.has(key)).map(([,row]) => row);
  const removed = known.filter(key => !entries.has(key));
  return { ...(practices.length ? {practices} : {}), ...(removed.length ? {removed_practices:removed} : {}) };
}
