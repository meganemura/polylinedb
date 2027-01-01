import type { SqlExecutor } from '../store/sql.ts';
import { PolylinedbError } from '../store/errors.ts';
import { deliverReviews } from './mission-review.ts';
import { resolveRequests } from './retirement.ts';

type DB = Pick<SqlExecutor,'batch'>;
type Principal = {actor:string;session:string};
const offerLife = 86400000;

// Recheck authority, membership and the successor registration at acceptance.
// Only the joining session can offer its own role. A different agent must lead
// a strict ancestor. Each offer covers precisely one membership. A successor
// already in the role keeps that membership, so it cannot inherit a short
// assignment. Recheck on acceptance in case the successor joined meanwhile.
const eligible = `WITH RECURSIVE ancestors(role) AS (
    SELECT parent FROM board_roles WHERE project=? AND role=?
    UNION SELECT r.parent FROM board_roles r JOIN ancestors p ON r.role=p.role WHERE r.project=?
  ), candidates AS (
    SELECT m.*,t.name,t.task,t.blocker,t.topic,s.id AS successor,s.name AS destination,
      u.actor AS recipient_actor,u.session_id AS recipient_session
    FROM board_members m JOIN agent_tags t ON t.id=m.agent
    JOIN agent_tags s ON s.project=t.project AND s.name=?
    JOIN agent_sessions u ON u.project=s.project AND u.name=s.name
    WHERE m.project=? AND m.role=? AND t.name=? AND t.id<>s.id
      AND NOT EXISTS(SELECT 1 FROM retired_agents WHERE agent IN (s.id,t.id))
      AND NOT EXISTS(SELECT 1 FROM board_members b WHERE b.agent=m.agent AND b.joined<>m.joined)
      AND NOT EXISTS(SELECT 1 FROM board_members b WHERE b.agent=s.id AND b.role=m.role
        AND (b.actor<>u.actor OR b.session_id<>u.session_id
          OR EXISTS(SELECT 1 FROM staffing_jobs j WHERE j.id=m.opening_id AND j.term='short')))
      AND (SELECT count(*) FROM agent_sessions WHERE project=s.project AND name=s.name)=1
  ), authorized AS (
    SELECT c.*,a.id AS manager,x.actor AS offered_by,x.session_id AS offered_session
    FROM candidates c JOIN agent_sessions x ON x.project=c.project
    JOIN agent_tags a ON a.project=x.project AND a.name=x.name
    WHERE a.id NOT IN (SELECT agent FROM retired_agents)
      AND ((a.id=c.agent AND c.actor=x.actor AND c.session_id=x.session_id)
        OR EXISTS (SELECT 1 FROM current_managers l JOIN ancestors r ON l.role=r.role
          WHERE l.project=c.project AND l.actor=x.actor AND l.session_id=x.session_id))
  )`;

// Runs only after a refusal, so an accepted change pays nothing for the reason.
// Everything named here is already on the board that the caller can read.
async function conflict(db:DB,project:string,who:Principal,member:string,role:string,
  successor:string,action:'offer'|'accept',now:number) {
  const [roles,successors,offers] = await db.batch([{
    sql:`SELECT m.role,j.term FROM board_members m JOIN agent_tags t ON t.id=m.agent
      LEFT JOIN staffing_jobs j ON j.id=m.opening_id
      WHERE m.project=? AND t.name=? ORDER BY m.role`,params:[project,member],
  },{
    sql:`SELECT u.actor=? AND u.session_id=? AS caller,
        EXISTS(SELECT 1 FROM retired_agents WHERE agent=s.id) AS retired,
        EXISTS(SELECT 1 FROM board_members b WHERE b.agent=s.id AND b.role=?) AS joined,
        EXISTS(SELECT 1 FROM board_members b WHERE b.agent=s.id AND b.role=?
          AND (b.actor<>u.actor OR b.session_id<>u.session_id)) AS elsewhere
      FROM agent_tags s JOIN agent_sessions u ON u.project=s.project AND u.name=s.name
      WHERE s.project=? AND s.name=?`,params:[who.actor,who.session,role,role,project,successor],
  },{
    sql:`SELECT s.name AS successor,o.role,o.offered_at FROM agent_reliefs o
      JOIN agent_tags t ON t.id=o.member JOIN agent_tags s ON s.id=o.successor
      WHERE o.project=? AND t.name=? AND o.accepted_token IS NULL`,params:[project,member],
  }]);
  const held = roles.rows.map(r=>String(r.role));
  const offer = offers.rows[0];
  const reason = !held.includes(role) ? `${member} is not a member of ${role}.`
    : held.length>1 ? `${member} holds several roles (${held.join(', ')}). A pause covers an agent with one role.`
    : member===successor ? 'Name a different agent as the successor.'
    : !successors.rows.length ? `${successor} is not registered in this project. Register the successor first.`
    : successors.rows.some(r=>r.retired) ? `${successor} has retired or is paused. Choose an active successor.`
    : successors.rows.length>1 ? `Several sessions are registered as ${successor}. The successor needs a name of its own.`
    : successors.rows[0].elsewhere ? `${successor} joined ${role} from another session. Use that session or another successor.`
    : roles.rows[0]?.term==='short' && successors.rows[0].joined
      ? `To preserve the short assignment, choose a successor who has not joined ${role}.`
    : action==='offer' ? `Offer from the session in which ${member} joined ${role}, or as the leader of a role above it.`
    : !offer || offer.role!==role ? `There is no open offer from ${member} for ${role}. Ask ${member} or a leader above the role to offer it.`
    : offer.successor!==successor || !successors.rows[0].caller ? `The open offer names ${offer.successor}. Only that agent can accept it.`
    : Number(offer.offered_at)<=now-offerLife ? 'The offer is older than 24 hours. Ask for a new offer.'
    : 'The assignment or its leader changed after the offer. Ask for a new offer.';
  return new PolylinedbError('staffing_conflict',reason,409);
}

export async function relief(db:DB,project:string,who:Principal,member:string,role:string,
  successor:string,action:'offer'|'accept',reason?:string,returnAt?:number) {
  const scope = [project,role,project,successor,project,role,member];
  const now = Date.now();
  if (action==='offer') {
    if (!reason?.trim() || (returnAt!==undefined && returnAt<=now)) {
      throw new PolylinedbError('invalid_input','Give a reason and omit the return time unless it is in the future.');
    }
    const [offer] = await db.batch([{
      sql:`${eligible}
        INSERT INTO agent_reliefs(project,role,member,successor,manager,actor,session_id,joined,reason,return_at,offered_at)
        SELECT project,role,agent,successor,manager,offered_by,offered_session,joined,?,?,?
        FROM authorized WHERE offered_by=? AND offered_session=?
        ON CONFLICT(member) WHERE accepted_token IS NULL DO UPDATE SET
          role=excluded.role,successor=excluded.successor,manager=excluded.manager,actor=excluded.actor,
          session_id=excluded.session_id,joined=excluded.joined,reason=excluded.reason,
          return_at=excluded.return_at,offered_at=excluded.offered_at
        RETURNING offered_at,return_at`,
      params:[...scope,reason,returnAt ?? null,now,who.actor,who.session],
    }]);
    if (!offer.rows.length) throw await conflict(db,project,who,member,role,successor,action,now);
    return {action,member,role,successor,...offer.rows[0]};
  }
  if (action!=='accept' || reason!==undefined || returnAt!==undefined) {
    throw new PolylinedbError('invalid_input','Accept the existing offer without changing its terms.');
  }
  const token = crypto.randomUUID();
  // Every write is gated by the same archive token. Add the successor before
  // changing selected so the composite foreign key holds at every statement.
  const accepted = 'SELECT member FROM agent_reliefs WHERE accepted_token=?';
  const [archive] = await db.batch([{
    sql:`${eligible}
      INSERT INTO agent_retirements(token,project,agent,manager,reason,successor,ended,task,blocker,topic,memberships)
      SELECT ?,c.project,c.agent,c.manager,o.reason,c.destination,?,c.task,c.blocker,c.topic,
        json_array(json_object('role',c.role,'actor',c.actor,'session',c.session_id,'joined',c.joined))
      FROM authorized c JOIN agent_reliefs o ON o.joined=c.joined AND o.member=c.agent AND o.role=c.role
        AND o.successor=c.successor AND o.manager=c.manager AND o.actor=c.offered_by AND o.session_id=c.offered_session
      WHERE o.accepted_token IS NULL AND o.offered_at>? AND c.recipient_actor=? AND c.recipient_session=?
      RETURNING ended`,
    params:[...scope,token,now,now-offerLife,who.actor,who.session],
  },{
    sql:`UPDATE agent_reliefs SET accepted_token=? WHERE accepted_token IS NULL
      AND member=(SELECT agent FROM agent_retirements WHERE token=?)`,
    params:[token,token],
  },{
    sql:`INSERT INTO board_members(project,role,agent,actor,session_id,opening_id)
      SELECT project,role,successor,?,?,(SELECT opening_id FROM board_members WHERE joined=agent_reliefs.joined)
      FROM agent_reliefs WHERE accepted_token=?
      ON CONFLICT(project,role,agent) DO NOTHING`,
    params:[who.actor,who.session,token],
  },{
    sql:`UPDATE agent_reliefs SET accepted_join=(SELECT joined FROM board_members b
        WHERE b.agent=agent_reliefs.successor AND b.role=agent_reliefs.role),
      claim_ids=(SELECT json_group_array(issue_id) FROM (
        SELECT c.issue_id FROM issue_claims c JOIN board_members b ON b.actor=c.actor AND b.session_id=c.session_id
        JOIN memory_store_identity d ON d.singleton=1 AND d.incarnation=c.incarnation
        JOIN issues i ON i.id=c.issue_id JOIN room_projects p ON p.current_name=i.project AND p.project=b.project
        WHERE b.joined=agent_reliefs.joined AND c.released_at IS NULL AND c.expires_at>unixepoch()
        ORDER BY c.expires_at,c.issue_id LIMIT 6))
      WHERE accepted_token=?`,params:[token],
  },{
    sql:`UPDATE board_roles SET selected=(SELECT successor FROM agent_reliefs WHERE accepted_token=?)
      WHERE project=? AND role=? AND EXISTS(SELECT 1 FROM board_leads
        WHERE project=? AND role=? AND leader IN (${accepted}))`,
    params:[token,project,role,project,role,token],
  },...resolveRequests(token,'relief'),{
    // Deleting the old membership revokes its hiring grant. It never moves.
    sql:`DELETE FROM board_members WHERE agent IN (${accepted})`,params:[token],
  },{
    sql:`UPDATE agent_tags SET task=NULL,blocker=NULL,topic=NULL,status=NULL,next_check=NULL,role=NULL,goal=NULL
      WHERE id IN (${accepted})`,params:[token],
  },...deliverReviews(project)]);
  if (!archive.rows.length) throw await conflict(db,project,who,member,role,successor,action,now);
  return {action,member,role,successor,paused_at:archive.rows[0].ended,next:'resume'};
}

// A member that stopped without warning cannot declare its own pause. A leader
// above every role it holds may record one. Only the standby text changes, so
// the task, leadership, requests and claims stay for the return, and the
// member's next task report clears the mark. The second line names the
// recorder. A member's own standby cannot contain a line break, so nobody can
// write that line for themselves. A third line keeps what the member last said
// about its state, such as who wakes it, also when the record is corrected.
// A member's own pause text is never replaced. The member gets a notice,
// because it may still be working and is the only one who knows.
export async function recordPause(db:DB,project:string,who:Principal,member:string,reason:string) {
  const now = Date.now(), at = new Date(now).toISOString(), key = 'board-pause:'+crypto.randomUUID();
  const [marked] = await db.batch([{
    sql:`WITH RECURSIVE
        caller AS (SELECT a.id,a.name,s.actor,s.session_id FROM agent_sessions s JOIN agent_tags a USING(project,name)
          WHERE s.project=? AND s.actor=? AND s.session_id=? AND a.id NOT IN (SELECT agent FROM retired_agents)),
        managed(role) AS (
          SELECT r.role FROM board_roles r JOIN current_managers m ON m.project=r.project AND m.role=r.parent
            JOIN caller c ON c.actor=m.actor AND c.session_id=m.session_id WHERE r.project=?
          UNION SELECT r.role FROM board_roles r JOIN managed d ON r.parent=d.role WHERE r.project=?)
      UPDATE agent_tags SET status=char(10)||'休止中：'||?||char(10)||(SELECT name FROM caller)||' '||?||coalesce((
          SELECT char(10)||said FROM (SELECT CASE
            WHEN status GLOB char(10)||'休止中[：:]*' THEN CASE WHEN instr(record,char(10))>0 THEN substr(record,instr(record,char(10))+1) END
            WHEN substr(status,1,1)=char(10) THEN substr(status,2) ELSE replace(status,char(10),' ') END AS said
            FROM (SELECT substr(status,2+instr(substr(status,2),char(10))) AS record)) WHERE said<>''),'')
      WHERE project=? AND name=? AND id NOT IN (SELECT agent FROM retired_agents)
        AND id<>(SELECT id FROM caller)
        AND EXISTS(SELECT 1 FROM board_members m WHERE m.agent=agent_tags.id)
        AND NOT EXISTS(SELECT 1 FROM board_members m WHERE m.agent=agent_tags.id AND m.role NOT IN (SELECT role FROM managed))
        AND NOT (coalesce(status,'') GLOB char(10)||'休止中[：:]*' AND instr(substr(status,2),char(10))=0)
      RETURNING name,last_check`,
    params:[project,who.actor,who.session,project,project,reason.trim(),at,project,member],
  },{
    sql:`INSERT INTO room_messages(project,room,kind,send_key,writer,body,sent_at,urgency)
      SELECT t.project,'#help','notice',?,a.id,CASE WHEN coalesce((SELECT language FROM board_settings WHERE project=t.project),'ja')='ja'
        THEN a.name||' があなたを休止中と記録しました。作業を続けているなら、check の task でいまの作業を報告すると記録は消えます。理由: '||?
        ELSE a.name||' recorded you as paused. If you are still working, report your task with check and the record goes away. Reason: '||? END,?,'break'
      FROM agent_tags t JOIN agent_sessions s ON s.project=t.project AND s.actor=? AND s.session_id=?
        JOIN agent_tags a ON a.project=s.project AND a.name=s.name
      WHERE t.project=? AND t.name=? AND instr(t.status,char(10)||a.name||' '||?)>0`,
    params:[key,reason.trim(),reason.trim(),now,who.actor,who.session,project,member,at],
  },{
    sql:`INSERT INTO room_delivery(project,room,message,reader,addressed)
      SELECT m.project,m.room,m.id,t.id,1 FROM room_messages m JOIN agent_tags t ON t.project=m.project
      WHERE m.send_key=? AND t.name=?`,params:[key,member],
  },...deliverReviews(project)]);
  if (!marked.rows.length) throw new PolylinedbError('staffing_conflict',
    'Only a leader above every role of an active member may record its pause. A pause the member declared is kept.',409);
  return {action:'pause',member,recorded_at:now,last_check:marked.rows[0].last_check};
}

// A former address is not consent to show a different person a new message.
export async function checkPausedRecipients(db:DB,project:string,names:string[]) {
  if (!names.length) return;
  const [paused] = await db.batch([{
    sql:`WITH addresses AS (
        SELECT name,id FROM agent_tags WHERE project=?
        UNION ALL SELECT name,agent FROM agent_aliases WHERE project=?)
      SELECT a.name AS member,s.name AS successor FROM addresses a JOIN retired_agents r ON r.agent=a.id
        JOIN agent_reliefs o ON o.accepted_token=r.token JOIN agent_tags s ON s.id=o.successor
      WHERE a.name IN (SELECT value FROM json_each(?))`,
    params:[project,project,JSON.stringify(names)],
  }]);
  if (paused.rows.length) throw new PolylinedbError('staffing_conflict',
    'A recipient is paused. Confirm the successor before addressing a new message.',409,{paused:paused.rows});
}
