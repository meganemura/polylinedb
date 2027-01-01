// A registration records a session's declaration. GitHub supplies the state separately.
import type { SqlExecutor } from '../store/sql.ts';
import { PolylinedbError } from '../store/errors.ts';
type DB = Pick<SqlExecutor,'batch'>;

export async function registerPull(db: DB, project: string, who: {actor:string;session:string}, role: string, url: string) {
  const match = /^https:\/\/github\.com\/([a-z0-9][a-z0-9-]*\/[a-z0-9_.-]+)\/pull\/([1-9]\d*)$/i.exec(url);
  if (!match || /\/\.{1,2}$/.test(match[1]) || !Number.isSafeInteger(Number(match[2])))
    throw new PolylinedbError('invalid_input','Use https://github.com/owner/repository/pull/number.');
  const repository = match[1].toLowerCase(), number = Number(match[2]);
  const [result] = await db.batch([{
    sql: `INSERT INTO board_pulls(project,repository,number,agent,registered_name,role,registered_at)
      SELECT m.project,?,?,m.agent,a.name,m.role,? FROM board_members m JOIN agent_tags a ON a.id=m.agent
      WHERE m.project=? AND m.role=? AND m.actor=? AND m.session_id=?
        AND NOT EXISTS (SELECT 1 FROM retired_agents WHERE agent=m.agent)
      ON CONFLICT(project,repository,number) DO UPDATE SET number=excluded.number
        WHERE board_pulls.agent=excluded.agent AND board_pulls.role=excluded.role
      RETURNING registered_name,role,registered_at,state`,
    params:[repository,number,Date.now(),project,role,who.actor,who.session],
  }]);
  if (!result.rows.length) throw new PolylinedbError('board_conflict','Check your role membership and existing pull request attribution.',409);
  return {repository,number,...result.rows[0]};
}

export async function pullHistory(db: DB, project: string, kind: 'agent'|'role', name: string) {
  const [result] = await db.batch([{
    sql: `WITH ranked AS (
      SELECT repository,number,coalesce(state,'unknown') AS bucket,checked_at,
        count(*) OVER (PARTITION BY state) AS total,
        row_number() OVER (PARTITION BY state ORDER BY registered_at DESC,repository,number) AS position
      FROM board_pulls WHERE project=? AND ${kind==='role' ? 'role=?' :
        'agent=(SELECT id FROM agent_tags WHERE project=board_pulls.project AND name=?)'}
    ) SELECT * FROM ranked WHERE position<=10 ORDER BY bucket,position`,
    params:[project,name],
  }]);
  return result.rows;
}

// A missing timestamp must not turn ordinary completed work into a release wait.
export async function latestReleaseTimes(db:DB,project:string,now=Date.now()):Promise<Record<string,number>> {
  try {
    const [scan]=await db.batch([{
      sql:'SELECT published FROM release_times WHERE project=? AND checked_at BETWEEN ? AND ?',
      params:[project,now-3600000,now],
    }]);
    const times:Record<string,number>=JSON.parse(String(scan.rows[0]?.published??'{}'));
    return Object.fromEntries(Object.entries(times).filter(([key])=>
      !key.startsWith('@') && (times['@'+key]??now)>=now-3600000));
  } catch (error) {
    if (/no such table: (main\.)?release_times\b/i.test(String(error))) return {};
    throw error;
  }
}
