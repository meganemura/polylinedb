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

// Only the authenticated human board action calls this. The previous value
// prevents a stale tab from replacing a newer mission.
export async function saveRootMission(db:DB,project:string,role:string,previous:string,value:string) {
  const mission=missionText(value);
  const key='board-mission:'+crypto.randomUUID();
  const guard="project=? AND role=? AND parent IS NULL AND coalesce(mission,'')=?";
  const scope=[project,role,previous];
  const review=crypto.randomUUID();
  const [seen,, , ,result]=await db.batch([{
    // A duplicate submission may carry the old value after the first save.
    sql:`SELECT mission FROM board_roles WHERE project=? AND role=? AND parent IS NULL`,params:[project,role],
  },{
    // Room messages require a member FK. Use one member for transport only,
    // identify the board as sender in the inbox and deliver to every member.
    sql:`INSERT INTO room_messages(project,room,kind,send_key,writer,body,sent_at,urgency)
      SELECT project,'#help','notice',?,(SELECT min(agent) FROM board_members WHERE project=? AND role=?),
        CASE WHEN coalesce((SELECT language FROM board_settings WHERE project=?),'ja')='ja'
          THEN 'オーナーが「'||role||'」のミッションを変更しました。pd_run で読み直してください。'
          ELSE 'The owner changed the mission of "'||role||'". Read it again with pd_run.' END,?,'break'
      FROM board_roles WHERE ${guard} AND mission IS NOT ?
        AND EXISTS(SELECT 1 FROM board_members WHERE project=? AND role=?)`,
    params:[key,project,role,project,Date.now(),...scope,mission,project,role],
  },{
    sql:`INSERT INTO room_delivery(project,room,message,reader,addressed)
      SELECT m.project,m.room,m.id,b.agent,1 FROM room_messages m JOIN board_members b ON b.project=m.project
      WHERE m.send_key=? AND b.role=?`,params:[key,role],
  },changeRecord({project,role,key:review,mission,owner:true,guard,guardParams:scope,
    // A root without a member still asks the roles below, so any member of the room can carry the record.
    writer:`coalesce((SELECT min(agent) FROM board_members WHERE project=? AND role=?),(SELECT min(agent) FROM room_members WHERE project=? AND room='#help'))`,
    writerParams:[project,role,project]}),{
    sql:`UPDATE board_roles SET mission=? WHERE ${guard} AND mission IS NOT ? RETURNING role`,
    params:[mission,...scope,mission],
  },{
    sql:`UPDATE staffing_jobs SET mission=? WHERE changes()=1 AND project=? AND role=? AND kind='role' AND state='open'`,
    params:[mission,project,role],
  },...passDown(project,review)]);
  if (!result.rows.length && seen.rows[0]?.mission!==mission)
    throw new PolylinedbError('board_conflict','最上位の部署を開き直して、現在のミッションを確認してください。',409);
}
