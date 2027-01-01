export { saveRootMission } from './root-mission.ts';
export { practiceRows } from './practices.ts';
export { missionReviews, reviewHistory, roundBelow } from './mission-review.ts';
export type { Approval, ReviewRow, ReviewEntry } from './mission-review.ts';

export { pullHistory } from './pulls.ts';
export { latestReleaseTimes } from './pulls.ts';
export { currentRole } from './rename-role.ts';
export { mergedPullCounts, todayJst, saveMergedPulls, type Merge } from './merged-pulls.ts';
import type { SqlExecutor } from '../store/sql.ts';
import { PolylinedbError } from '../store/errors.ts';
import { changeRecord, deliverReviews, passDown } from './mission-review.ts';

type DB = Pick<SqlExecutor,'batch'>;
type Principal = { actor: string; session: string };
const denied = () => new PolylinedbError('board_conflict','Check the hierarchy, leadership session and membership.',409);

// Authority follows the session that joined, even when another session uses its display name.
const leads = `SELECT l.role FROM board_leads l JOIN board_members m
  ON m.project=l.project AND m.role=l.role AND m.agent=l.leader
  WHERE m.project=? AND m.actor=? AND m.session_id=?`;


export async function joinRole(db: DB, project: string, who: Principal, role: string, id: number, job: number | null = null) {
  // A named job admits its one member, so a join that came first leaves nothing to join.
  const [, , result] = await db.batch([{
    sql: `INSERT INTO board_members(project,role,agent,actor,session_id,opening_id)
      SELECT project,role,?,?,?,(SELECT j.id FROM staffing_jobs j WHERE j.project=board_roles.project AND j.role=board_roles.role AND j.kind='opening' AND j.state='open') FROM board_roles WHERE project=? AND role=? AND ? NOT IN (SELECT agent FROM retired_agents)
        AND (? IS NULL OR EXISTS(SELECT 1 FROM staffing_jobs WHERE id=? AND state='open')) ON CONFLICT DO NOTHING RETURNING joined`,
    params: [id,who.actor,who.session,project,role,id,job,job],
  }, {
    sql: `UPDATE staffing_jobs SET state='filled' WHERE project=? AND role=? AND state='open' AND changes()=1`,
    params:[project,role],
  }, {
    sql: `SELECT a.name AS leader FROM board_leads l JOIN agent_tags a ON a.id=l.leader
      JOIN board_members m ON m.project=l.project AND m.role=l.role
      WHERE l.project=? AND l.role=? AND m.agent=? AND m.actor=? AND m.session_id=?`,
    params: [project,role,id,who.actor,who.session],
  },...deliverReviews(project)]);
  if (!result.rows.length) throw denied();
  return {role, ...result.rows[0]};
}

// Only the authenticated human management route passes null.
export async function appoint(db: DB, project: string, who: Principal | null, role: string, member: string) {
  const [result] = await db.batch([{
    sql: `WITH RECURSIVE ancestors(role) AS (
        SELECT parent FROM board_roles WHERE project=? AND role=?
        UNION ALL SELECT r.parent FROM board_roles r JOIN ancestors p ON r.role=p.role WHERE r.project=?
      )
      UPDATE board_roles SET selected=(SELECT id FROM agent_tags WHERE project=? AND name=?)
      WHERE project=? AND role=? AND EXISTS (
        SELECT 1 FROM board_members m JOIN agent_tags a ON a.id=m.agent
        WHERE m.project=? AND m.role=? AND a.name=?)
      AND (? OR EXISTS (SELECT role FROM ancestors WHERE role IN (${leads}))) RETURNING role`,
    params: [project,role,project,project,member,project,role,project,role,member,
      Number(!who),project,who?.actor ?? null,who?.session ?? null],
  }, {
    sql:`DELETE FROM hiring_grants WHERE project=? AND role=? AND NOT EXISTS (SELECT 1 FROM current_managers c WHERE c.joined=hiring_grants.joined)`,params:[project,role],
  },...deliverReviews(project)]);
  if (!result.rows.length) throw denied();
  return {role,leader:member};
}

// The text is direction for the role, never permission: each member acts on what its own user confirmed.
export async function rewriteRole(db: DB, project: string, who: Principal, id: number, role: string,
  text: { mission?: string; purpose?: string; reason?: string }) {
  const mission = text.mission ?? null, purpose = text.purpose ?? null, key = crypto.randomUUID();
  const above = `WITH RECURSIVE ancestors(role) AS (
      SELECT parent FROM board_roles WHERE project=? AND role=?
      UNION SELECT r.parent FROM board_roles r JOIN ancestors p ON r.role=p.role WHERE r.project=?
    )`;
  const allowed = `EXISTS (SELECT role FROM ancestors WHERE role IN (${leads}))`;
  const review = crypto.randomUUID();
  const record = text.mission === undefined ? [] : [changeRecord({project,role,key:review,mission:text.mission,reason:text.reason,
    cte:above,cteParams:[project,role,project],writer:'?',writerParams:[id],guard:allowed,guardParams:[project,who.actor,who.session]})];
  // The notice and the record compare against the old text, so they run before the update and a retry tells nobody twice.
  const results = await db.batch([...record,{
    sql: `${above}
      INSERT INTO room_messages(project,room,kind,send_key,writer,body,sent_at,urgency)
      SELECT b.project,'#help','notice',?,?,CASE WHEN coalesce((SELECT language FROM board_settings WHERE project=b.project),'ja')='ja'
        THEN 'ロール「'||b.role||'」のミッションか職務内容が変わりました。pd_run で読み直してください。'
        ELSE 'The mission or job description of role "'||b.role||'" changed. Read it again with pd_run.' END,?,'break'
      FROM board_roles b WHERE b.project=? AND b.role=? AND ${allowed}
      AND (b.purpose IS NOT coalesce(?,b.purpose) OR b.mission IS NOT coalesce(?,b.mission))
      AND EXISTS (SELECT 1 FROM board_members WHERE project=b.project AND role=b.role AND agent<>?)`,
    params: [project,role,project,key,id,Date.now(),project,role,project,who.actor,who.session,purpose,mission,id],
  }, {
    sql: `INSERT INTO room_delivery(project,room,message,reader,addressed)
      SELECT m.project,m.room,m.id,b.agent,1 FROM room_messages m JOIN board_members b ON b.project=m.project
      WHERE m.send_key=? AND b.role=? AND b.agent<>m.writer`,
    params: [key,role],
  }, {
    sql: `${above}
      UPDATE board_roles SET purpose=coalesce(?,purpose),mission=coalesce(?,mission)
      WHERE project=? AND role=? AND ${allowed} RETURNING role,mission,purpose`,
    params: [project,role,project,purpose,mission,project,role,project,who.actor,who.session],
  }, {
    // A new role stays an open request until somebody joins, and pd_run shows both texts.
    sql: `UPDATE staffing_jobs SET (mission,purpose)=(SELECT mission,purpose FROM board_roles WHERE project=? AND role=?)
      WHERE project=? AND role=? AND kind='role' AND state='open'`,
    params: [project,role,project,role],
  },...record.length ? passDown(project,review) : []]);
  const [result, , asked] = results.slice(record.length+2);
  if (!result.rows.length) {
    const [top] = await db.batch([{sql:'SELECT 1 FROM board_roles WHERE project=? AND role=? AND parent IS NULL',params:[project,role]}]);
    if (top.rows.length) throw new PolylinedbError('board_conflict',
      'Only the owner changes the top role. When the owner approved a new mission in your own conversation, give previous, owner_words and approved_at with it.',409);
    throw denied();
  }
  return {...result.rows[0],...(asked?.rows.length ? {asked:asked.rows.map(r=>r.role)} : {})};
}

export async function setLanguage(db: DB, project: string, language: string) {
  if (!/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(language) || language.length > 35) {
    throw new PolylinedbError('invalid_input','Use a language tag such as ja or en.');
  }
  await db.batch([{
    sql: 'INSERT INTO board_settings VALUES (?,?) ON CONFLICT(project) DO UPDATE SET language=excluded.language',
    params: [project,language],
  }]);
}

function roleRows(project:string) {
  return {sql:`SELECT l.role,l.parent,b.mission,l.purpose,a.name AS leader,c.joined,c.hiring,s.signal,s.progress,s.evidence,s.need,s.reported FROM board_leads l
      JOIN board_roles b ON b.project=l.project AND b.role=l.role LEFT JOIN agent_tags a ON a.id=l.leader LEFT JOIN current_managers c ON c.project=l.project AND c.role=l.role
      LEFT JOIN mission_signals s ON s.id=(SELECT id FROM mission_signals
        WHERE project=l.project AND role=l.role AND active=1 AND leader=l.leader AND membership=c.joined AND mission=b.mission
        ORDER BY id DESC LIMIT 1)
      WHERE l.project=? ORDER BY l.role`,params:[project]};
}

// The summary follows work relationships, not the whole reporting chain.
// Unfinished requests keep a contact visible across department boundaries.
export async function focusedBoard(db:DB, project:string, id:number, agent:string) {
  const [roles,members,agents,contacts,jobs] = await db.batch([
    roleRows(project),
    {sql:`SELECT m.role,a.name FROM board_members m JOIN agent_tags a ON a.id=m.agent
      WHERE m.project=? ORDER BY m.joined`,params:[project]},
    {sql:`SELECT name,topic,CASE WHEN topic IS NOT NULL THEN 'blocked'
      WHEN substr(status,1,1)=char(10) THEN 'standby' WHEN task IS NOT NULL THEN 'working' ELSE 'idle' END AS state
      FROM agent_tags WHERE project=? AND id NOT IN (SELECT agent FROM retired_agents)
      ORDER BY topic IS NULL,name`,params:[project]},
    {sql:`SELECT DISTINCT a.name FROM room_messages m JOIN room_delivery d ON m.id=d.message
      JOIN agent_tags a ON a.id=CASE WHEN m.writer=? THEN d.reader ELSE m.writer END
      WHERE m.project=? AND m.kind='request' AND d.addressed=1 AND d.state IN ('delivered','started')
      AND (m.writer=? OR d.reader=?)`,params:[id,project,id,id]},
    {sql:"SELECT role FROM staffing_jobs WHERE project=? AND state='open'",params:[project]},
  ]);
  const mine = new Set(members.rows.filter(m=>m.name===agent).map(m=>m.role));
  const led = new Set(roles.rows.filter(r=>r.leader===agent).map(r=>r.role));
  const parents = new Set(roles.rows.filter(r=>mine.has(r.role) && r.parent!=null).map(r=>r.parent));
  const ledParents = new Set(roles.rows.filter(r=>led.has(r.role) && r.parent!=null).map(r=>r.parent));
  const visible = roles.rows.filter(r=>mine.has(r.role) || parents.has(r.role) ||
    led.has(r.parent) || ledParents.has(r.parent));
  const peers = new Set(contacts.rows.map(row=>row.name));
  peers.add(agent);
  for (const r of visible) peers.add(r.leader);
  for (const m of members.rows) if (mine.has(m.role)) peers.add(m.name);
  const included = new Set(visible.map(r=>r.role));
  return {
    agents:agents.rows.filter(a=>peers.has(a.name)),
    roles:visible.map(({role,parent,leader,joined,hiring,signal,progress,need,reported})=>({
      role,parent,leader,joined,hiring,...(led.has(parent) && signal ? {signal,progress,need,reported} : {})
    })),
    members:members.rows.filter(m=>included.has(m.role) && peers.has(m.name)),
    openings:jobs.rows.filter(j=>!mine.size || included.has(j.role)).length,
  };
}

export async function teamBoard(db: DB, project: string) {
  const [settings,agents,roles,members,comments,jobs,history] = await db.batch([
    {sql:'SELECT language FROM board_settings WHERE project=?',params:[project]},
    {sql:`SELECT agent_tags.name,kind,goal,last_check,next_check,task,blocker,topic,report.model,report.effort,report.reported_at,
      CASE WHEN substr(status,1,1) IS NOT char(10) THEN status END AS status,
      CASE WHEN substr(status,1,1)=char(10) THEN substr(status,2) END AS standby,
      CASE WHEN substr(status,1,1)=char(10) THEN pending.request_since END AS request_since,
      CASE WHEN substr(status,1,1)=char(10) THEN pending.request_count END AS request_count
      FROM agent_tags LEFT JOIN agent_sessions report ON report.rowid=(
        SELECT s.rowid FROM agent_sessions s WHERE s.project=agent_tags.project AND s.name=agent_tags.name
          AND s.reported_at IS NOT NULL ORDER BY s.reported_at DESC,s.rowid DESC LIMIT 1
      ) LEFT JOIN (
        SELECT d.reader,count(*) AS request_count,min(CASE WHEN d.state='started' THEN d.expected ELSE m.sent_at END) AS request_since
        FROM room_messages m JOIN room_delivery d ON d.message=m.id
        -- Only a request has a state. Saying so keeps the copies of every notice from being read.
        WHERE m.project=? AND m.kind='request' AND d.addressed=1 AND (d.state='delivered' OR (d.state='started' AND d.expected<?))
        GROUP BY d.reader
      ) pending ON pending.reader=agent_tags.id
      WHERE agent_tags.project=? AND NOT EXISTS (SELECT 1 FROM retired_agents r WHERE r.agent=agent_tags.id)
      ORDER BY blocker IS NULL,agent_tags.name`,params:[project,Date.now(),project]},
    roleRows(project),
    {sql:`SELECT m.role,a.name FROM board_members m JOIN agent_tags a ON a.id=m.agent
      WHERE m.project=? ORDER BY m.joined`,params:[project]},
    {sql:`SELECT m.topic,m.body,a.name AS writer,m.sent_at FROM room_messages m
      JOIN agent_tags a ON a.id=m.writer JOIN agent_tags t ON t.project=m.project AND t.topic=m.topic
      WHERE m.project=? AND m.room='#help' ORDER BY m.id DESC LIMIT 100`,params:[project]},
    {sql:`SELECT j.id,j.kind,j.term,j.role,j.parent,j.mission,j.purpose,j.priority,j.state,CASE WHEN j.decision GLOB 'owner:*' THEN NULL ELSE a.name END AS proposer FROM staffing_jobs j JOIN agent_tags a ON a.id=j.proposer WHERE j.project=? AND j.state IN ('pending','open') ORDER BY j.id`,params:[project]},
    {sql:`SELECT 'agent' AS kind,a.name,r.reason,r.successor,r.ended
      FROM agent_retirements r JOIN agent_tags a ON a.id=r.agent AND a.project=r.project WHERE r.project=?
      UNION ALL
      SELECT 'role',role,reason,NULL,closed FROM closed_roles WHERE project=?
      ORDER BY ended DESC,kind,name,reason LIMIT 50`,params:[project,project]},
  ]);
  return {project,language:String(settings.rows[0]?.language ?? 'ja'),agents:agents.rows,
    jobs:jobs.rows,history:history.rows,roles:roles.rows,members:members.rows,comments:comments.rows};
}

export async function comment(db: DB, project: string, id: number, topic: string, body: string) {
  const key = crypto.randomUUID();
  const [result] = await db.batch([{
    sql: `INSERT INTO room_messages(project,room,topic,kind,send_key,writer,body,sent_at,urgency)
      SELECT project,'#help',topic,'notice',?,?,?,?,'break' FROM agent_tags
      WHERE project=? AND topic=? AND blocker IS NOT NULL RETURNING id`,
    params: [key,id,body,Date.now(),project,topic],
  },{
    sql: `INSERT INTO room_delivery(project,room,message,reader,addressed)
      SELECT m.project,m.room,m.id,t.id,1 FROM room_messages m
      JOIN agent_tags t ON t.project=m.project AND t.topic=m.topic WHERE m.send_key=? AND t.id<>m.writer`,
    params:[key],
  }]);
  if (!result.rows.length) throw new PolylinedbError('topic_closed','Refresh team_board to see current questions.',409);
  return { message: result.rows[0].id };
}

// Legacy names are flattened by project_rename. Resolve the visible name and
// the permanent key together so sessions never have to change identities.
export async function roomProject(db: DB, name: string) {
  const [result] = await db.batch([{
    sql: `SELECT p.project, n.current_name FROM
      (SELECT coalesce((SELECT moved_to FROM project_moves WHERE project=?),?) AS current_name) n
      LEFT JOIN room_projects p USING(current_name)`,params:[name,name],
  }]);
  const row = result.rows[0];
  return { key: String(row.project ?? row.current_name), current: String(row.current_name) };
}

export async function boardProjects(db: DB) {
  const [result] = await db.batch([{sql:'SELECT current_name AS project FROM room_projects ORDER BY current_name',params:[]}]);
  return result.rows.map(row => String(row.project));
}

// The board reads only explicitly named vocabulary. Never expose ordinary notes.
export async function boardTerms(db: DB, project: string, query: string, page: number) {
  const [terms] = await db.batch([{
    sql: `SELECT id,title,body,version FROM memories WHERE project=?
      AND (title GLOB 'Core term: ?*' OR title GLOB 'Term: ?*' OR title GLOB 'Proposed term: ?*')
      AND (instr(lower(substr(title,instr(title,': ')+2)),lower(?)) OR instr(lower(body),lower(?)))
      ORDER BY lower(substr(title,instr(title,': ')+2))=lower(?) DESC,
        title GLOB 'Proposed term: *', title, id LIMIT 31 OFFSET ?`,
    params: [project,query,query,query,page*30],
  }]);
  return { terms:terms.rows.slice(0,30), more:terms.rows.length>30 };
}

// Only fetch the labels for links on the team tree, never the definitions.
export async function missionTerms(db: DB, project: string) {
  const [result] = await db.batch([{
    sql: `SELECT DISTINCT substr(title,instr(title,': ')+2) AS name
      FROM memories WHERE project=? AND (title GLOB 'Core term: ?*' OR title GLOB 'Term: ?*')
      ORDER BY name LIMIT 500`,params:[project],
  }]);
  return result.rows.map(r=>String(r.name));
}
