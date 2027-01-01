/**
 * Which department an issue belongs to, and its place inside it. Priority comes first and is the issue's own. The place
 * only orders issues of equal priority. An issue without a row has no department.
 * The store keeps every change, written by triggers of migrations/metrics.sql.
 */
import type { SqlExecutor } from '../store/sql.ts';
import { PolylinedbError } from '../store/errors.ts';
import { departmentNamed, heirs, metricsMissing, requireLeader, withTables } from './metrics.ts';

type DB = Pick<SqlExecutor,'batch'>;
type Who = { actor: string; session: string };
const listed = 50;

// An agent names an issue by its present key, and the tables hold its id.
async function issueIds(db: DB, current: string, names: readonly string[]): Promise<string[]> {
  const [found] = await db.batch([{
    sql:`SELECT j.key,i.id FROM json_each(?) j JOIN issues i ON i.id=coalesce((SELECT issue_id FROM issue_keys WHERE key=j.value),j.value)
      WHERE i.project=? ORDER BY j.key`,params:[JSON.stringify(names),current],
  }]);
  if (found.rows.length !== names.length) throw new PolylinedbError('not_found','Each issue must be one of this project.',404);
  return found.rows.map(row => String(row.id));
}

/** The issues of one department in its order, or null where the tables are missing. */
export async function departmentIssueIds(db: DB, project: string, role: string): Promise<string[] | null> {
  try {
    const [rows] = await db.batch([{
      sql:`SELECT p.issue FROM issue_departments p JOIN departments d ON d.id=p.department
        WHERE d.project=? AND d.name=? AND d.closed IS NULL ORDER BY p.position,p.issue`,params:[project,role],
    }]);
    return rows.rows.map(row => String(row.issue));
  } catch (error) { if (metricsMissing(error)) return null; throw error; }
}

/** The department an issue belongs to now, by id or key. Null where there is none, and where the tables are missing. */
export async function issueDepartment(db: DB, id: string): Promise<string | null> {
  try {
    const [found] = await db.batch([{
      sql:`SELECT d.name FROM issue_departments p JOIN departments d ON d.id=p.department
        WHERE p.issue=coalesce((SELECT issue_id FROM issue_keys WHERE key=?),?) AND d.closed IS NULL`,params:[id,id],
    }]);
    return found.rows[0] ? String(found.rows[0].name) : null;
  } catch (error) { if (metricsMissing(error)) return null; throw error; }
}

/**
 * Issues a department could take: those its members hold now without a department, and those of a department that was
 * merged into it. What a closed department left to nobody is offered to the top one. Nothing is assigned by itself.
 */
export async function offeredIssues(db: DB, project: string, current: string, role: string) {
  const [rows] = await db.batch([{
    sql:`WITH RECURSIVE ${heirs},held(issue,name) AS (
        SELECT c.issue_id,s.name FROM issue_claims c JOIN memory_store_identity d ON d.singleton=1 AND d.incarnation=c.incarnation
        JOIN agent_sessions s ON s.project=? AND s.actor=c.actor AND s.session_id=c.session_id
        JOIN agent_tags a ON a.project=s.project AND a.name=s.name JOIN board_members m ON m.project=s.project AND m.agent=a.id AND m.role=?
        WHERE c.released_at IS NULL AND c.expires_at>unixepoch()
      )
      SELECT i.id,coalesce(k.key,i.id) AS key,substr(i.body,1,160) AS body,h.name AS held_by,o.name AS former FROM issues i
      LEFT JOIN held h ON h.issue=i.id LEFT JOIN issue_departments p ON p.issue=i.id LEFT JOIN departments o ON o.id=p.department
      LEFT JOIN heirs heir ON heir.former=o.id
      LEFT JOIN departments n ON n.project=? AND n.name=? AND n.closed IS NULL AND o.closed IS NOT NULL
        AND (n.id=heir.id OR (heir.id IS NULL AND n.parent IS NULL)) LEFT JOIN issue_keys k ON k.issue_id=i.id AND k.current=1
      WHERE i.project=? AND i.status<>'closed' AND (o.id IS NULL OR o.closed IS NOT NULL) AND (h.issue IS NOT NULL OR n.id IS NOT NULL)
      ORDER BY i.priority,p.position,i.sort_key LIMIT 20`,params:[project,project,role,project,role,current],
  }]);
  return rows.rows;
}

/** Puts issues into a department, behind those already there. Without a department they belong to none. */
export async function assignIssues(db: DB, project: string, current: string, by: string, names: readonly string[], role?: string, now = Date.now()) {
  const department = role === undefined ? null : await departmentNamed(db,project,role);
  const ids = await issueIds(db,current,names);
  const [changed] = await db.batch([{
    sql:`INSERT INTO issue_departments(issue,department,position,changed_by,changed)
      SELECT j.value,?,(SELECT coalesce(max(position),0) FROM issue_departments WHERE department IS ?)+j.key+1,?,? FROM json_each(?) j
      WHERE ? IS NOT NULL OR EXISTS(SELECT 1 FROM issue_departments WHERE issue=j.value)
      ON CONFLICT(issue) DO UPDATE SET department=excluded.department,position=excluded.position,changed_by=excluded.changed_by,changed=excluded.changed
      WHERE issue_departments.department IS NOT excluded.department RETURNING issue`,
    params:[department,department,by,now,JSON.stringify(ids),department],
  }]);
  return {role:role ?? null,changed:changed.rows.length};
}

/** Puts the named issues first, in this order. Issues of a higher priority still stand above them. */
async function orderIssues(db: DB, project: string, current: string, by: string, role: string, names: readonly string[], now: number) {
  const department = await departmentNamed(db,project,role);
  const ids = await issueIds(db,current,names);
  const json = JSON.stringify(ids);
  const [changed] = await db.batch([{
    sql:`WITH first(place) AS MATERIALIZED (SELECT min(position) FROM issue_departments WHERE department=?)
      UPDATE issue_departments SET position=(SELECT place FROM first)-?+(SELECT key FROM json_each(?) WHERE value=issue),changed_by=?,changed=?
      WHERE department=? AND issue IN (SELECT value FROM json_each(?))
        AND (SELECT count(*) FROM issue_departments WHERE department=? AND issue IN (SELECT value FROM json_each(?)))=? RETURNING issue`,
    params:[department,ids.length,json,by,now,department,json,department,json,ids.length],
  }]);
  if (changed.rows.length !== ids.length) throw new PolylinedbError('department_conflict','Each issue must belong to this department first. Use action=assign.',409);
  return {role,ordered:ids.length};
}

/** Exchanges two neighbours of a department, as the screen shows them. A stale screen changes nothing. */
export async function raiseIssue(db: DB, project: string, by: string, role: string, issue: string, above: string, now = Date.now()) {
  const department = await departmentNamed(db,project,role);
  const [seen] = await db.batch([{
    sql:`SELECT p.issue,p.position FROM issue_departments p JOIN issues i ON i.id=p.issue WHERE p.department=? AND p.issue IN (?,?)
      AND i.priority=(SELECT priority FROM issues WHERE id=?)`,params:[department,issue,above,issue],
  }]);
  const place = (id: string) => seen.rows.find(row => row.issue === id)?.position;
  const from = Number(place(issue)),to = Number(place(above));
  if (issue === above || !(to < from)) return false;
  const move = (id: string, old: number, next: number) => ({
    sql:`UPDATE issue_departments SET position=?,changed_by=?,changed=? WHERE issue=? AND department=? AND position=?`,params:[next,by,now,id,department,old]});
  await db.batch([move(issue,from,to),move(above,to,from)]);
  return true;
}

export async function departmentIssueAction(db: DB, project: string, current: string, who: Who, agent: string, action: string, role: string | undefined, issues: string[] | undefined): Promise<Record<string,unknown>> {
  return withTables(async () => {
    if (action === 'assign') {
      if (!issues) throw new PolylinedbError('invalid_input','Name the issues.');
      return assignIssues(db,project,current,agent,issues,role);
    }
    if (!role) throw new PolylinedbError('invalid_input','Name the department in role.');
    if (action === 'order') {
      if (!issues) throw new PolylinedbError('invalid_input','Name the issues.');
      await requireLeader(db,project,who,role);
      return orderIssues(db,project,current,agent,role,issues,Date.now());
    }
    const department = await departmentNamed(db,project,role);
    const [[rows],offered] = await Promise.all([db.batch([{
      sql:`SELECT coalesce(k.key,i.id) AS id,substr(i.body,1,160) AS body,i.status,i.priority,
          CASE WHEN c.incarnation=d.incarnation AND c.released_at IS NULL AND c.expires_at>unixepoch() THEN c.agent_label END AS held_by,
          (SELECT count(*) FROM dependencies x JOIN issues b ON b.id=x.blocker_id WHERE x.dependent_id=i.id AND b.status<>'closed') AS waits_on
        FROM issue_departments p JOIN issues i ON i.id=p.issue JOIN memory_store_identity d ON d.singleton=1
        LEFT JOIN issue_keys k ON k.issue_id=i.id AND k.current=1 LEFT JOIN issue_claims c ON c.issue_id=i.id
        WHERE p.department=? AND i.project=? AND i.status<>'closed' ORDER BY i.priority,p.position,p.issue LIMIT ?`,params:[department,current,listed+1],
    }]),offeredIssues(db,project,current,role)]);
    return {role,issues:rows.rows.slice(0,listed),more:rows.rows.length>listed,offered:offered.map(({key,body,held_by,former}) => ({id:key,body,held_by,former}))};
  });
}
