import type { SqlExecutor } from '../store/sql.ts';
import { PolylinedbError } from '../store/errors.ts';

type DB = Pick<SqlExecutor,'batch'>;
const missing = (error:unknown) => /no such table: (main\.)?department_renames\b/i.test(String(error));

// Older stores can still route current labels before the rename migration.
export async function withFormerNames<T>(read:(history:boolean)=>Promise<T>):Promise<T> {
  try { return await read(true); }
  catch (error) {
    if (missing(error) || /no such table: (main\.)?departments\b/i.test(String(error))) return read(false);
    throw error;
  }
}

export const slug = (name: string) => name.toLowerCase().replaceAll(/[^\p{L}\p{N}]+/gu,'-');
export function departmentNames(project:string,history:boolean) {
  return {sql:`SELECT d.name,${history?'r.old_name':'NULL'} AS former FROM departments d
      ${history?'LEFT JOIN department_renames r ON r.project=d.project AND r.department=d.id':''}
      WHERE d.project=? AND d.closed IS NULL ORDER BY d.id`,params:[project]};
}

export function formerLabels(rows:readonly Record<string,unknown>[]) {
  const live=new Set(rows.map(row=>slug(String(row.name))));
  const candidates=new Map<string,string|null>();
  for (const row of rows) if (row.former) {
    const key=slug(String(row.former)),name=String(row.name);
    if (!live.has(key)) candidates.set(key,candidates.has(key) && candidates.get(key)!==name ? null : name);
  }
  // check historically replaced spaces only. Keep those spellings for unambiguous names.
  for (const row of rows) if (row.former && candidates.get(slug(String(row.former)))===row.name) {
    candidates.set(String(row.former),String(row.name));
  }
  return [...candidates].filter((entry):entry is [string,string]=>entry[1]!==null);
}

export async function currentRole(db:DB,project:string,role:string) {
  try {
    const [result] = await db.batch([{
      sql:`SELECT d.name FROM department_renames r JOIN departments d ON d.id=r.department
        WHERE r.project=? AND r.old_name=? AND d.project=r.project AND d.closed IS NULL`,
      params:[project,role],
    }]);
    return String(result.rows[0]?.name ?? role);
  } catch (error) {
    if (missing(error)) return role;
    throw error;
  }
}

export async function renameRole(db:DB,project:string,current:string,who:{actor:string;session:string},agent:string,
  role:string,name:string,words?:string,at?:number) {
  const now = Date.now();
  if (!name.trim() || name.trim()!==name || /[\x00-\x1f\x7f]/u.test(name) ||
      (words!==undefined || at!==undefined) && (!words?.trim() || !at || at<1 || at>now+300000))
    throw new PolylinedbError('invalid_input','Give a clean new_name. For the root include exact owner_words and approved_at in Unix milliseconds.');
  try {
    const [result] = await db.batch([{
      sql:`WITH RECURSIVE ancestors(role) AS (
          SELECT parent FROM board_roles WHERE project=?1 AND role=?2
          UNION SELECT b.parent FROM board_roles b JOIN ancestors a ON b.role=a.role WHERE b.project=?1
        )
        INSERT INTO department_renames(project,current_project,department,old_name,new_name,actor,agent,changed,owner_words,approved_at)
        SELECT ?1,?4,d.id,b.role,?3,?5,?7,?8,?9,?10 FROM board_roles b
        JOIN departments d ON d.project=b.project AND d.name=b.role AND d.closed IS NULL
        WHERE b.project=?1 AND b.role=?2 AND (
          (b.parent IS NULL AND ?9 IS NOT NULL AND EXISTS (
            SELECT 1 FROM board_members WHERE project=?1 AND role=?2 AND actor=?5 AND session_id=?6))
          OR (b.parent IS NOT NULL AND ?9 IS NULL AND EXISTS (
            SELECT 1 FROM current_managers WHERE project=?1 AND actor=?5 AND session_id=?6 AND role IN ancestors)))
        AND NOT EXISTS (SELECT 1 FROM departments WHERE project=?1 AND name=?3 COLLATE NOCASE)
        AND NOT EXISTS (SELECT 1 FROM department_renames WHERE project=?1 AND old_name=?3 COLLATE NOCASE
          AND (department<>d.id OR old_name<>?3 OR NOT EXISTS (
            SELECT 1 FROM sqlite_master WHERE type='trigger' AND name='restore_department_name')))
        AND NOT EXISTS (SELECT 1 FROM staffing_jobs WHERE project=?1 AND role=?3 COLLATE NOCASE AND state IN ('pending','open'))
        AND NOT EXISTS (SELECT 1 FROM memories WHERE project=?4 AND title='Role handoff: '||?3)
        AND NOT EXISTS (SELECT 1 FROM room_messages WHERE project=?1 AND topic='mission-review:'||?3)
        RETURNING department,old_name,new_name,changed`,
      params:[project,role,name,current,who.actor,who.session,agent,now,words??null,at??null],
    }]);
    if (!result.rows.length) throw new PolylinedbError('request_conflict',
      'Use the current role and an unused name or its own exact former name after department-returns.sql. A higher leader may rename a descendant. Only a root member with direct owner approval may rename the root.',409);
    return result.rows[0];
  } catch (error) {
    if (missing(error)) throw new PolylinedbError('invalid_input','Apply department-renames.sql before renaming roles.');
    throw error;
  }
}
