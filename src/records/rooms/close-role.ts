import type { SqlExecutor } from '../store/sql.ts';
import { PolylinedbError } from '../store/errors.ts';
import { deliverReviews } from './mission-review.ts';

export async function closeRole(db: Pick<SqlExecutor,'batch'>, project: string,
  who: { actor: string; session: string }, role: string, reason: string) {
  if (!reason.trim()) throw new PolylinedbError('invalid_input','Give a reason for closing the role.');
  const token = crypto.randomUUID();
  // Walk up from the target. One session may lead several ancestors, so record one manager.
  const [archive] = await db.batch([{
    sql:`WITH RECURSIVE ancestors(role) AS (
        SELECT parent FROM board_roles WHERE project=? AND role=?
        UNION SELECT r.parent FROM board_roles r JOIN ancestors a ON r.role=a.role WHERE r.project=?
      )
      INSERT INTO closed_roles(token,project,role,parent,purpose,mission,reason,manager,manager_role,actor,session_id,closed)
      SELECT ?,r.project,r.role,r.parent,r.purpose,r.mission,?,c.agent,c.role,c.actor,c.session_id,?
      FROM board_roles r JOIN current_managers c ON c.project=r.project AND c.role IN ancestors
      WHERE r.project=? AND r.role=? AND r.parent IS NOT NULL AND c.actor=? AND c.session_id=?
        AND NOT EXISTS(SELECT 1 FROM board_members m WHERE m.project=r.project AND m.role=r.role)
        AND NOT EXISTS(SELECT 1 FROM board_roles b WHERE b.project=r.project AND b.parent=r.role)
        AND NOT EXISTS(SELECT 1 FROM staffing_jobs j WHERE j.project=r.project
          AND (j.role=r.role OR j.parent=r.role) AND j.state IN ('pending','open'))
      ORDER BY c.joined LIMIT 1 RETURNING role,parent,reason`,
    params:[project,role,project,token,reason,Date.now(),project,role,who.actor,who.session],
  },{
    sql:`DELETE FROM board_roles WHERE project=? AND role=?
      AND EXISTS(SELECT 1 FROM closed_roles WHERE token=? AND project=board_roles.project AND role=board_roles.role)`,
    params:[project,role,token],
  },...deliverReviews(project)]);
  if (!archive.rows.length) throw new PolylinedbError('staffing_conflict',
    'Only an ancestor manager can close an empty non-root leaf with no pending or open jobs.',409);
  return archive.rows[0];
}
