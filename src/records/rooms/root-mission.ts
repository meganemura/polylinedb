import type { SqlExecutor } from '../store/sql.ts';
import { PolylinedbError } from '../store/errors.ts';
import { changeRecord, passDown } from './mission-review.ts';

type DB = Pick<SqlExecutor,'batch'>;

export function missionText(value:string) {
  const mission=value.replace(/\r\n?/g,'\n').trim();
  if (!mission || mission.length>1000 || mission.includes('\0'))
    throw new PolylinedbError('invalid_input','ミッションを1〜1000文字で入力してください。',400);
  return mission;
}

// What an agent states when it registers a mission that the owner approved in its own conversation.
type Approval = { id:number; name:string; actor:string; session:string; words:string; at:number };

// The human board action calls this without an approval. An agent passes one, and
// then only a session that joined the top role may write. The Worker cannot check
// the owner's words, so the log keeps them beside the former text and the board
// shows both. The previous value prevents a stale tab or an older draft from
// replacing a newer mission.
export async function saveRootMission(db:DB,project:string,role:string,previous:string,value:string,by?:Approval) {
  const mission=missionText(value);
  const key='board-mission:'+crypto.randomUUID();
  const member='EXISTS(SELECT 1 FROM board_members WHERE project=? AND role=? AND agent=? AND actor=? AND session_id=?)';
  const guard="project=? AND role=? AND parent IS NULL AND coalesce(mission,'')=?"+(by ? ' AND '+member : '');
  const joined=by ? [project,role,by.id,by.actor,by.session] : [];
  const scope=[project,role,previous,...joined];
  const review=crypto.randomUUID();
  const [seen,, , ,result,,asked]=await db.batch([{
    // A duplicate submission may carry the old value after the first save.
    sql:`SELECT mission,${by ? member : '1'} AS member FROM board_roles WHERE project=? AND role=? AND parent IS NULL`,params:[...joined,project,role],
  },{
    // Room messages require a member FK. Use one member for transport only,
    // identify the board as sender in the inbox and deliver to every member.
    sql:`INSERT INTO room_messages(project,room,kind,send_key,writer,body,sent_at,urgency)
      SELECT project,'#help','notice',?,coalesce(?,(SELECT min(agent) FROM board_members WHERE project=? AND role=?)),
        CASE WHEN coalesce((SELECT language FROM board_settings WHERE project=?),'ja')='ja'
          THEN ?||'「'||role||'」のミッションを変更しました。pd_run で読み直してください。'
          ELSE ?||' the mission of "'||role||'". Read it again with pd_run.' END,?,'break'
      FROM board_roles WHERE ${guard} AND mission IS NOT ?
        AND EXISTS(SELECT 1 FROM board_members WHERE project=? AND role=? AND agent IS NOT ?)`,
    params:[key,by?.id ?? null,project,role,project,by ? by.name+' が、オーナーの承認を受けて' : 'オーナーが',
      by ? by.name+', with the owner\'s approval, changed' : 'The owner changed',Date.now(),...scope,mission,project,role,by?.id ?? null],
  },{
    sql:`INSERT INTO room_delivery(project,room,message,reader,addressed)
      SELECT m.project,m.room,m.id,b.agent,1 FROM room_messages m JOIN board_members b ON b.project=m.project
      WHERE m.send_key=? AND b.role=? AND b.agent IS NOT ?`,params:[key,role,by?.id ?? null],
  },changeRecord({project,role,key:review,mission,owner:!by,approval:by && {words:by.words,at:by.at},guard,guardParams:scope,
    // A root without a member still asks the roles below, so any member of the room can carry the record.
    writer:`coalesce(?,(SELECT min(agent) FROM board_members WHERE project=? AND role=?),(SELECT min(agent) FROM room_members WHERE project=? AND room='#help'))`,
    writerParams:[by?.id ?? null,project,role,project]}),{
    sql:`UPDATE board_roles SET mission=? WHERE ${guard} AND mission IS NOT ? RETURNING role`,
    params:[mission,...scope,mission],
  },{
    sql:`UPDATE staffing_jobs SET mission=? WHERE changes()=1 AND project=? AND role=? AND kind='role' AND state='open'`,
    params:[mission,project,role],
  },...passDown(project,review)]);
  const now=seen.rows[0];
  if (by && !now?.member)
    throw new PolylinedbError('board_conflict','Only a session that joined the top role registers a mission the owner approved. Any other role is changed by a leader above it.',409);
  if (!result.rows.length && now?.mission!==mission)
    throw new PolylinedbError('board_conflict',by ? 'The mission is no longer the text in previous. Read pd_run, show the owner the current text, and ask again.'
      : '最上位の部署を開き直して、現在のミッションを確認してください。',409);
  return {role,mission,before:now?.mission ?? null,changed:result.rows.length>0,asked:asked.rows.map(r=>String(r.role))};
}
