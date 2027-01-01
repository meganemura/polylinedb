import type { SqlExecutor, SqlStatement } from '../store/sql.ts';
import { PolylinedbError } from '../store/errors.ts';
import { deliverReviews } from './mission-review.ts';

type DB = Pick<SqlExecutor,'batch'>;
type Principal = { actor:string; session:string };
type Pending = 'decline' | 'handoff';

// The archive token gates every change in this batch. Reply in the retiring
// member's room and name the decision maker, who may not belong to that room.
export function resolveRequests(token: string, pending: Pending|'relief'): SqlStatement[] {
  const moving = Number(pending !== 'decline');
  // A pause hands the role's unfinished requests to the successor when that
  // successor already belongs to the room. A direct body stays hidden only
  // when the successor cannot see the room. Retirement still moves a request
  // only when the successor already received it as a broadcast observer.
  const pause = pending==='relief';
  const successorInRoom = `EXISTS(SELECT 1 FROM room_members m WHERE m.project=d.project AND m.room=d.room AND m.agent=successor.id)`;
  // A successor who already finished the same request keeps that result.
  // Saying it passed would hide that the unfinished copy is gone.
  // IS, not =. A missing copy or a withdrawn copy has a null state, and
  // null = 'done' is unknown, so NOT of that comparison would skip the handoff
  // notice and claim the successor had already finished the request.
  const successorDone = `copy.state IS 'done'`;
  const transfer = pause ? `${successorInRoom} AND NOT (${successorDone})` : moving;
  // The successor may itself have sent the request. It now does that work, so a
  // copy in its own inbox would ask it to answer itself. Only tell it so.
  const own = moving ? 'request.writer=successor.id' : '0';
  const declinedJa = pause
    ? "' は未対応です。後任は '||r.successor||' です。必要なら再依頼してください。'"
    : "' は退任のため未対応です。'";
  const declinedEn = pause
    ? "' declined. The successor is '||r.successor||'. Reassign if still needed. '"
    : "' declined on retirement. '";
  return [{
    sql: `INSERT INTO room_messages(project,room,kind,send_key,reply_to,writer,body,sent_at,urgency)
      SELECT r.project,d.room,'notice',r.token||':'||d.message,d.message,r.agent,
        CASE WHEN coalesce(b.language,'ja')='ja'
          THEN ${pause?"'休止処理（'":"'退任処理（'"}||a.name||'） 依頼 #'||d.message||
            CASE WHEN ${own} THEN ' は、依頼した '||r.successor||' が後任として担当します。'
              WHEN ${transfer} THEN ' を '||r.successor||' に引き継ぎました。'
              ${pause?`WHEN ${successorInRoom} THEN ' は後任 '||r.successor||' が対応済みです。'`:''}
              ELSE ${declinedJa} END
          ELSE ${pause?"'Pause by '":"'Retirement by '"}||a.name||': request #'||d.message||
            CASE WHEN ${own} THEN ' stays with its sender '||r.successor||', who now holds the work. '
              WHEN ${transfer} THEN ' passed to '||r.successor||'. '
              ${pause?`WHEN ${successorInRoom} THEN ' was already finished by '||r.successor||'. '`:''}
              ELSE ${declinedEn} END
        END||r.reason,r.ended,'break'
      FROM agent_retirements r JOIN room_delivery d ON d.reader=r.agent
      JOIN agent_tags a ON a.id=r.manager LEFT JOIN board_settings b ON b.project=r.project
      LEFT JOIN agent_tags successor ON successor.project=r.project AND successor.name=r.successor
      LEFT JOIN room_delivery copy ON copy.reader=successor.id AND copy.message=d.message
      JOIN room_messages request ON request.id=d.message
      WHERE r.token=? AND d.state IN ('delivered','started')`,
    params:[token],
  },{
    // An already-read broadcast stays read. Alert the successor separately
    // in that case. An unread copy will itself arrive in the addressed inbox.
    sql: `INSERT INTO room_delivery(project,room,message,reader,addressed)
      SELECT n.project,n.room,n.id,m.writer,1 FROM room_messages n JOIN room_messages m ON n.reply_to=m.id
        WHERE n.send_key GLOB ?
      UNION ALL
      SELECT n.project,n.room,n.id,s.id,1 FROM agent_retirements r
        JOIN agent_tags s ON s.project=r.project AND s.name=r.successor
        JOIN room_messages n ON n.send_key GLOB ?
        JOIN room_delivery d ON d.reader=s.id AND d.message=n.reply_to
        JOIN room_messages request ON request.id=d.message AND request.writer<>s.id
        WHERE r.token=? AND ? AND d.read_at IS NOT NULL AND d.addressed=0 AND d.state IS NULL`,
    params:[token+':*',token+':*',token,moving],
  },{
    sql: `UPDATE room_delivery SET addressed=1,state='delivered'
      WHERE ? AND addressed=0 AND state IS NULL AND reader=(SELECT s.id FROM agent_retirements r JOIN agent_tags s
        ON s.project=r.project AND s.name=r.successor WHERE r.token=?)
      AND message IN (SELECT d.message FROM room_delivery d JOIN agent_retirements r ON r.agent=d.reader
        JOIN room_messages request ON request.id=d.message AND request.writer<>room_delivery.reader
        WHERE r.token=? AND d.state IN ('delivered','started'))`,
    params:[moving,token,token],
  },{
    // Insert before the old delivery is declined, while its state still names
    // an unfinished request. The room membership foreign key requires the
    // successor to have joined that room already.
    sql: `INSERT INTO room_delivery(project,room,message,reader,addressed,state)
      SELECT d.project,d.room,d.message,s.id,1,'delivered'
      FROM agent_retirements r JOIN agent_tags s ON s.project=r.project AND s.name=r.successor
      JOIN room_delivery d ON d.reader=r.agent
      JOIN room_members m ON m.project=d.project AND m.room=d.room AND m.agent=s.id
      JOIN room_messages request ON request.id=d.message AND request.writer<>s.id
      WHERE r.token=? AND ? AND d.state IN ('delivered','started')
        AND NOT EXISTS(SELECT 1 FROM room_delivery copy WHERE copy.reader=s.id AND copy.message=d.message)`,
    params:[token,Number(pause)],
  },{
    // A declined or withdrawn copy is already there, so the insert above skips
    // it. Withdrawal leaves state null and keeps the row. The role's unfinished
    // request has to be visible to the successor again. A copy the successor
    // already finished stays finished. Observer copies were given a state above.
    sql: `UPDATE room_delivery SET addressed=1,state='delivered',expected=NULL,read_at=NULL
      WHERE ? AND reader=(SELECT s.id FROM agent_retirements r JOIN agent_tags s
        ON s.project=r.project AND s.name=r.successor WHERE r.token=?)
      AND (state IS NULL OR state NOT IN ('delivered','started','done'))
      AND message IN (SELECT d.message FROM room_delivery d JOIN agent_retirements r ON r.agent=d.reader
        JOIN room_members m ON m.project=d.project AND m.room=d.room AND m.agent=room_delivery.reader
        JOIN room_messages request ON request.id=d.message AND request.writer<>room_delivery.reader
        WHERE r.token=? AND d.state IN ('delivered','started'))`,
    params:[Number(pause),token,token],
  },{
    sql: `UPDATE room_delivery SET state='declined',expected=NULL
      WHERE reader=(SELECT agent FROM agent_retirements WHERE token=?) AND state IN ('delivered','started')`,
    params:[token],
  }];
}

// Display names can be shared. Only the sessions that joined the roles may
// act for the member. For an unassigned name require a single registration.
export async function retire(db: DB, project: string, who: Principal, member: string, reason: string,
  successor?: string, pending?: Pending) {
  if (!reason.trim() || (pending === 'handoff' && !successor)) {
    throw new PolylinedbError('invalid_input','Give a retirement reason and name a successor for handoff.');
  }
  const token = crypto.randomUUID();
  const owner = 'SELECT agent FROM agent_retirements WHERE token=?';
  // Use the same authorization predicate for both the write and diagnostic
  // query. A failed authorization never reveals request IDs or role names.
  const scope = `WITH RECURSIVE
    caller AS (SELECT a.id,s.actor,s.session_id FROM agent_sessions s JOIN agent_tags a USING(project,name)
      WHERE s.project=? AND s.actor=? AND s.session_id=? AND a.id NOT IN (SELECT agent FROM retired_agents)),
    managed(role) AS (
      SELECT r.role FROM board_roles r JOIN current_managers m ON m.project=r.project AND m.role=r.parent
        JOIN caller c ON c.actor=m.actor AND c.session_id=m.session_id WHERE r.project=?
      UNION SELECT r.role FROM board_roles r JOIN managed d ON r.parent=d.role WHERE r.project=?),
    target AS (SELECT * FROM agent_tags WHERE project=? AND name=?),
    memberships AS (SELECT m.* FROM board_members m JOIN target t ON t.id=m.agent),
    authorized AS (
      SELECT t.*,c.id AS manager FROM target t CROSS JOIN caller c
      WHERE t.id NOT IN (SELECT agent FROM retired_agents)
        AND CASE WHEN c.id=t.id THEN
          (EXISTS(SELECT 1 FROM memberships) OR
            (SELECT count(*) FROM agent_sessions WHERE project=t.project AND name=t.name)=1)
          AND NOT EXISTS(SELECT 1 FROM memberships WHERE actor<>c.actor OR session_id<>c.session_id)
        ELSE EXISTS(SELECT 1 FROM memberships)
          AND NOT EXISTS(SELECT 1 FROM memberships WHERE role NOT IN (SELECT role FROM managed)) END),
    replacement AS (
      SELECT s.id FROM agent_tags s JOIN authorized t ON t.project=s.project
      WHERE s.name=? AND s.id<>t.id AND s.id NOT IN (SELECT agent FROM retired_agents)),
    leaders AS (
      SELECT l.role FROM board_leads l JOIN authorized t ON l.project=t.project AND l.leader=t.id
      WHERE l.parent IS NULL OR EXISTS(SELECT 1 FROM board_members m
        WHERE m.project=l.project AND m.role=l.role AND m.agent<>t.id)),
    blocked AS (
      SELECT d.message FROM room_delivery d JOIN authorized t ON d.reader=t.id
      WHERE d.state IN ('delivered','started') AND CASE ?
        WHEN 'decline' THEN 0
        WHEN 'handoff' THEN NOT EXISTS(SELECT 1 FROM room_delivery copy JOIN replacement s ON copy.reader=s.id
          WHERE copy.message=d.message AND copy.addressed=0 AND copy.state IS NULL)
          AND NOT EXISTS(SELECT 1 FROM room_messages request JOIN replacement s ON request.writer=s.id
          WHERE request.id=d.message)
        ELSE 1 END)`;
  const args = [project,who.actor,who.session,project,project,project,member,successor ?? null,pending ?? null];
  const [result, conflict] = await db.batch([{
    sql: `${scope}
      INSERT INTO agent_retirements(token,project,agent,manager,reason,successor,ended,task,blocker,topic,memberships)
      SELECT ?,t.project,t.id,t.manager,?,?,?,t.task,t.blocker,t.topic,
        (SELECT json_group_array(json_object('role',role,'actor',actor,'session',session_id,'joined',joined)) FROM memberships)
      FROM authorized t
      WHERE (? IS NULL OR EXISTS(SELECT 1 FROM replacement))
        AND NOT EXISTS(SELECT 1 FROM blocked) AND NOT EXISTS(SELECT 1 FROM leaders)
      RETURNING ended`,
    params:[...args,token,reason,successor ?? null,Date.now(),successor ?? null],
  },{
    sql:`${scope} SELECT (SELECT json_group_array(role) FROM leaders) AS roles,
      (SELECT json_group_array(message) FROM blocked) AS requests FROM authorized`,
    params:args,
  },...(pending ? resolveRequests(token,pending) : []),{
    sql:`UPDATE board_roles SET selected=NULL WHERE selected IN (${owner})`,params:[token],
  },{
    sql:`DELETE FROM board_members WHERE agent IN (${owner})`,params:[token],
  },{
    sql:`UPDATE agent_tags SET task=NULL,blocker=NULL,topic=NULL,status=NULL,next_check=NULL,role=NULL,goal=NULL
      WHERE id IN (${owner})`,params:[token],
  },...deliverReviews(project)]);
  if (!result.rows.length) {
    const row = conflict.rows[0];
    const details = row ? {roles:JSON.parse(String(row.roles)),requests:JSON.parse(String(row.requests)) as number[]} : undefined;
    const message = details?.requests.length
      ? 'Resolve blocking requests #' + details.requests.join(', #') + ' and check successor and leadership requirements.'
      : 'Check authority and successor, resolve incoming requests and appoint any required replacement leader.';
    throw new PolylinedbError('staffing_conflict',message,409,details);
  }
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
