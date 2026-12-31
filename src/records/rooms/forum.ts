import type { SqlExecutor } from '../store/sql.ts';
import { PolylinedbError } from '../store/errors.ts';

function conflict(message: string): never {
  throw new PolylinedbError('forum_conflict',message,409);
}

const active = 'NOT EXISTS(SELECT 1 FROM retired_agents WHERE agent=a.id)';
const latest = 'coalesce((SELECT max(id) FROM forum_entries WHERE issue_id=f.issue_id),0)';
const live = `c.released_at IS NULL AND c.expires_at>unixepoch()
  AND c.incarnation=(SELECT incarnation FROM memory_store_identity WHERE singleton=1)`;

export async function forum(db: Pick<SqlExecutor,'batch'>, project:string, current:string,
  who:{actor:string;session:string}, agent:number, args:Record<string,unknown>) {
  const issue = String(args.issue_id);
  const me = [agent,who.actor,who.session];
  const required = (...names:string[]) => {
    if (names.some(key=>args[key]===undefined)) throw new PolylinedbError('invalid_input','Missing required forum fields.',400,{fields:names});
  };
  if (args.action==='open') {
    required('participants','moderator','first_due','second_due');
    const participants = args.participants as string[];
    const names = JSON.stringify(participants);
    const first = Number(args.first_due), second = Number(args.second_due);
    if (!participants.length || participants.length!==new Set(participants).size || first>=second) conflict('Choose distinct participants and two increasing deadlines.');
    // Pin slots to unambiguous registrations. Neither labels nor claim display
    // names identify a participant on a shared Access account.
    const candidates = `SELECT a.name,a.id,s.actor,s.session_id FROM agent_tags a JOIN agent_sessions s USING(project,name)
      WHERE a.project=? AND ${active} GROUP BY a.id HAVING count(*)=1`;
    const [opened] = await db.batch([{
      sql:`WITH eligible AS (${candidates})
        INSERT INTO forums(issue_id,project,moderator,moderator_actor,moderator_session,first_due,second_due)
        SELECT i.id,?,m.id,m.actor,m.session_id,?,? FROM issues i CROSS JOIN eligible m
        WHERE i.id=? AND i.project=? AND i.created_by=? AND i.status IN ('open','in_progress') AND m.name=?
          AND ?>unixepoch('subsec')*1000
          AND NOT EXISTS(SELECT 1 FROM comments WHERE issue_id=i.id)
          AND NOT EXISTS(SELECT 1 FROM forums WHERE issue_id=i.id)
          AND (SELECT count(*) FROM eligible WHERE name IN (SELECT value FROM json_each(?)))=?
        RETURNING issue_id`,
      params:[project,project,first,second,issue,current,who.actor,String(args.moderator),first,names,participants.length],
    },{
      sql:`INSERT INTO forum_seats(issue_id,agent,actor,session_id)
        SELECT ?,id,actor,session_id FROM (${candidates})
        WHERE changes()=1 AND name IN (SELECT value FROM json_each(?))`,
      params:[issue,project,names],
    }]);
    if (!opened.rows.length) conflict('Use a fresh open issue, future deadlines and uniquely registered members.');
  } else if (args.action==='draft') {
    required('role','body','premise_version');
    const [draft] = await db.batch([{
      sql:`UPDATE forum_seats SET role=?,model=coalesce(?,(
          SELECT s.model FROM agent_sessions s WHERE s.project=? AND s.actor=forum_seats.actor AND s.session_id=forum_seats.session_id
        )),draft=?,premise_version=?,
          premise=(SELECT body FROM issues WHERE id=forum_seats.issue_id)
        WHERE issue_id=? AND agent=? AND actor=? AND session_id=? AND draft IS NULL
          AND EXISTS(SELECT 1 FROM forum_rounds f JOIN issues i ON i.id=f.issue_id
            WHERE f.issue_id=forum_seats.issue_id AND f.project=? AND i.project=? AND f.round=1 AND i.body_v=?)
          AND NOT EXISTS(SELECT 1 FROM issue_claims c WHERE c.issue_id=forum_seats.issue_id
            AND c.actor=? AND c.session_id=? AND ${live})
        RETURNING agent`,
      params:[String(args.role),args.model===undefined ? null : String(args.model),project,String(args.body),Number(args.premise_version),
        issue,...me,project,current,Number(args.premise_version),who.actor,who.session],
    }]);
    if (!draft.rows.length) conflict('Read the current premise. Draft once outside your claim before the first deadline.');
  } else if (args.action==='post') {
    required('body','round','generation','after','premise_version');
    const [posted] = await db.batch([{
      sql:`INSERT INTO forum_entries(issue_id,agent,round,body,premise_version,created_at)
        SELECT f.issue_id,s.agent,f.round,
          CASE WHEN f.round=1 THEN 'Initial (v'||s.premise_version||')'||char(10)||s.draft||char(10)||
            'After reading (v'||i.body_v||')'||char(10) ELSE '' END||?,i.body_v,unixepoch('subsec')*1000
        FROM forum_rounds f JOIN issues i ON i.id=f.issue_id JOIN forum_seats s USING(issue_id)
          JOIN issue_claims c USING(issue_id) JOIN agent_tags a ON a.id=s.agent
        WHERE f.issue_id=? AND f.project=? AND i.project=? AND i.body_v=? AND ${active}
          AND s.agent=? AND s.actor=? AND s.session_id=? AND s.draft IS NOT NULL
          AND f.round=? AND f.round>0 AND c.actor=s.actor AND c.session_id=s.session_id
          AND c.generation=? AND ${live} AND ${latest}=?
          AND (f.round=1 OR EXISTS(SELECT 1 FROM forum_entries p WHERE p.issue_id=f.issue_id AND p.agent=s.agent AND p.round=1))
        ON CONFLICT DO NOTHING RETURNING id`,
      params:[String(args.body),issue,project,current,Number(args.premise_version),...me,
        Number(args.round),Number(args.generation),Number(args.after)],
    }]);
    if (!posted.rows.length) conflict('Read the latest entries and premise. Check your seat, round and active claim generation before retrying.');
  } else if (args.action==='settle') {
    required('body','action_issue','assignee','changed');
    const key = crypto.randomUUID();
    const [settled] = await db.batch([{
      sql:`UPDATE forums SET conclusion=?,changed=?,action_issue=?,assignee=(
          SELECT id FROM agent_tags WHERE project=? AND name=?)
        WHERE issue_id=? AND project=? AND moderator=? AND moderator_actor=? AND moderator_session=?
          AND conclusion IS NULL AND EXISTS(SELECT 1 FROM forum_rounds f WHERE f.issue_id=forums.issue_id AND f.round=0)
          AND EXISTS(SELECT 1 FROM agent_tags a WHERE a.project=? AND a.name=? AND ${active})
          AND EXISTS(SELECT 1 FROM issues WHERE id=? AND id<>forums.issue_id AND project=? AND status IN ('open','in_progress'))
          AND EXISTS(SELECT 1 FROM issues WHERE id=forums.issue_id AND project=?)
        RETURNING issue_id`,
      params:[String(args.body),Number(args.changed),String(args.action_issue),project,String(args.assignee),
        issue,project,...me,project,String(args.assignee),String(args.action_issue),current,current],
    },{
      // Send a link only. A moderator cannot grant an assignee any authority.
      sql:`INSERT INTO room_messages(project,room,kind,send_key,writer,body,sent_at,urgency)
        SELECT f.project,'#help','notice',?,f.moderator,
          CASE WHEN coalesce(b.language,'ja')='ja' THEN 'フォーラム '||f.issue_id||' の引き継ぎ先は '||f.action_issue||' です。権限を確認してください。'
          ELSE 'Forum '||f.issue_id||' follow-up: '||f.action_issue||'. Confirm scope before acting.' END,
          ?, 'break' FROM forums f LEFT JOIN board_settings b ON b.project=f.project
          WHERE f.issue_id=? AND changes()=1 AND f.moderator<>f.assignee`,
      params:[key,Date.now(),issue],
    },{
      sql:`INSERT INTO room_delivery(project,room,message,reader,addressed)
        SELECT m.project,m.room,m.id,f.assignee,1 FROM room_messages m JOIN forums f ON f.project=m.project
        WHERE m.send_key=? AND f.issue_id=?`,params:[key,issue],
    }]);
    if (!settled.rows.length) conflict('Only the moderator may settle after both rounds. Name an active assignee and a separate open action issue.');
  }

  const [state,participants,entries] = await db.batch([{
    sql:`SELECT f.round,f.first_due,f.second_due,f.conclusion,f.action_issue,f.changed,m.name AS moderator,
        w.name AS assignee,i.body AS premise,i.body_v AS premise_version,s.draft,s.premise AS original_premise,
        s.premise_version AS original_version,
        (SELECT count(*) FROM forum_entries p WHERE p.issue_id=f.issue_id AND p.agent=s.agent) AS posted,
        d.incarnation,c.generation,c.revision,c.expires_at
      FROM forum_rounds f JOIN issues i ON i.id=f.issue_id JOIN agent_tags m ON m.id=f.moderator
      LEFT JOIN agent_tags w ON w.id=f.assignee
      LEFT JOIN forum_seats s ON s.issue_id=f.issue_id AND s.agent=? AND s.actor=? AND s.session_id=?
      LEFT JOIN issue_claims c ON c.issue_id=f.issue_id AND c.actor=s.actor AND c.session_id=s.session_id AND ${live}
      JOIN memory_store_identity d ON d.singleton=1 WHERE f.issue_id=? AND f.project=? AND i.project=?`,
    params:[...me,issue,project,current],
  },{
    sql:`SELECT a.name,s.role,s.model,s.draft IS NOT NULL AS drafted,count(e.id) AS posted,
        CASE WHEN f.round<>1 AND count(e.id)=0 THEN 1 WHEN f.round=0 AND count(e.id)=1 THEN 2 END AS absent_round
      FROM forum_seats s JOIN agent_tags a ON a.id=s.agent JOIN forum_rounds f USING(issue_id)
      LEFT JOIN forum_entries e ON e.issue_id=s.issue_id AND e.agent=s.agent WHERE f.issue_id=? GROUP BY s.agent ORDER BY s.agent`,
    params:[issue],
  },{
    sql:`SELECT e.id,a.name,e.round,e.body,e.premise_version,e.created_at FROM forum_entries e JOIN agent_tags a ON a.id=e.agent
      JOIN forum_rounds f USING(issue_id) WHERE f.issue_id=? AND (f.conclusion IS NOT NULL OR
        EXISTS(SELECT 1 FROM forum_seats s WHERE s.issue_id=f.issue_id AND s.agent=? AND s.actor=? AND s.session_id=? AND s.draft IS NOT NULL)
        OR (f.moderator=? AND f.moderator_actor=? AND f.moderator_session=? AND (f.round=0 OR NOT EXISTS(
          SELECT 1 FROM forum_seats s WHERE s.issue_id=f.issue_id AND s.agent=f.moderator))))
      ORDER BY e.id`,params:[issue,...me,...me],
  }]);
  const row = state.rows[0];
  if (!row) conflict('No forum for this project and issue.');
  const {incarnation,generation,revision,expires_at,...view} = row;
  const proof = {issue_id:issue,session_id:who.session,incarnation,generation};
  return {...view,participants:participants.rows,entries:entries.rows,after:entries.rows.at(-1)?.id ?? 0,
    ...(generation ? {generation,expires_at,claim_release:{claim_proof:proof,expected_revision:revision,request_id:crypto.randomUUID()}}
      : row.draft && row.round && Number(row.posted)+1===row.round ? {claim_acquire:{issue_id:issue,session_id:who.session,incarnation,ttl:600,request_id:crypto.randomUUID()}} : {})};
}
