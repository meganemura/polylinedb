import type { SqlExecutor } from '../store/sql.ts';
import { PolylinedbError } from '../store/errors.ts';

type DB = Pick<SqlExecutor,'batch'>;
type Principal = { actor:string; session:string };

// Display names can be shared. Only the sessions that joined the roles may
// act for the member. For an unassigned name require a single registration.
export async function retire(db: DB, project: string, who: Principal, member: string, reason: string, successor?: string) {
  const token = crypto.randomUUID();
  const owner = 'SELECT agent FROM agent_retirements WHERE token=?';
  const [result] = await db.batch([{
    sql: `WITH RECURSIVE
      caller AS (SELECT a.id,s.actor,s.session_id FROM agent_sessions s JOIN agent_tags a USING(project,name)
        WHERE s.project=? AND s.actor=? AND s.session_id=? AND a.id NOT IN (SELECT agent FROM retired_agents)),
      managed(role) AS (
        SELECT r.role FROM board_roles r JOIN current_managers m ON m.project=r.project AND m.role=r.parent
          JOIN caller c ON c.actor=m.actor AND c.session_id=m.session_id WHERE r.project=?
        UNION SELECT r.role FROM board_roles r JOIN managed d ON r.parent=d.role WHERE r.project=?),
      target AS (SELECT * FROM agent_tags WHERE project=? AND name=?),
      memberships AS (SELECT m.* FROM board_members m JOIN target t ON t.id=m.agent)
      INSERT INTO agent_retirements(token,project,agent,manager,reason,successor,ended,task,blocker,topic,memberships)
      SELECT ?,t.project,t.id,c.id,?,?,?,t.task,t.blocker,t.topic,
        (SELECT json_group_array(json_object('role',role,'actor',actor,'session',session_id,'joined',joined)) FROM memberships)
      FROM target t CROSS JOIN caller c
      WHERE t.id NOT IN (SELECT agent FROM retired_agents)
        AND (? IS NULL OR EXISTS(SELECT 1 FROM agent_tags s WHERE s.project=t.project AND s.name=?
          AND s.id<>t.id AND s.id NOT IN (SELECT agent FROM retired_agents)))
        AND NOT EXISTS(SELECT 1 FROM room_delivery WHERE reader=t.id AND state IN ('delivered','started'))
        AND NOT EXISTS(SELECT 1 FROM board_leads l WHERE l.project=t.project AND l.leader=t.id
          AND (l.parent IS NULL OR EXISTS(SELECT 1 FROM board_members m
            WHERE m.project=l.project AND m.role=l.role AND m.agent<>t.id)))
        AND CASE WHEN c.id=t.id THEN
          (EXISTS(SELECT 1 FROM memberships) OR
            (SELECT count(*) FROM agent_sessions WHERE project=t.project AND name=t.name)=1)
          AND NOT EXISTS(SELECT 1 FROM memberships WHERE actor<>c.actor OR session_id<>c.session_id)
        ELSE EXISTS(SELECT 1 FROM memberships)
          AND NOT EXISTS(SELECT 1 FROM memberships WHERE role NOT IN (SELECT role FROM managed)) END
      RETURNING ended`,
    params:[project,who.actor,who.session,project,project,project,member,token,reason,successor ?? null,
      Date.now(),successor ?? null,successor ?? null],
  },{
    sql:`UPDATE board_roles SET selected=NULL WHERE selected IN (${owner})`,params:[token],
  },{
    sql:`DELETE FROM board_members WHERE agent IN (${owner})`,params:[token],
  },{
    sql:`UPDATE agent_tags SET task=NULL,blocker=NULL,topic=NULL,status=NULL,next_check=NULL,role=NULL,goal=NULL
      WHERE id IN (${owner})`,params:[token],
  }]);
  if (!result.rows.length) throw new PolylinedbError('staffing_conflict',
    'Check every role, resolve incoming requests and appoint any required replacement leader before retiring.',409);
  return {member, successor:successor ?? null, ended:result.rows[0].ended};
}

export async function returnMember(db: DB, project: string, who: Principal) {
  const [result] = await db.batch([{
    sql:`UPDATE agent_retirements AS r SET returned=?,returned_by=?
      WHERE project=? AND returned IS NULL AND EXISTS (
        SELECT 1 FROM agent_sessions s JOIN agent_tags a USING(project,name)
        WHERE s.project=r.project AND a.id=r.agent AND s.actor=? AND s.session_id=?
        AND (json_array_length(r.memberships)=0 OR EXISTS (
          SELECT 1 FROM json_each(r.memberships) j WHERE json_extract(j.value,'$.actor')=s.actor
            AND json_extract(j.value,'$.session')=s.session_id)))
      RETURNING agent,returned`,
    params:[Date.now(),who.session,project,who.actor,who.session],
  },{
    sql:`UPDATE agent_tags SET last_check=? WHERE changes()=1 AND project=? AND name=(
      SELECT name FROM agent_sessions WHERE project=? AND actor=? AND session_id=?)`,
    params:[Date.now(),project,project,who.actor,who.session],
  }]);
  if (!result.rows.length) throw new PolylinedbError('staffing_conflict','Return with the original joining session.',409);
  return {returned:result.rows[0].returned,next:'confirm_role'};
}
