/** Mission reviews: a changed mission, or a request without a change, reaches the roles below one level at a time. */
import type { SqlExecutor } from '../store/sql.ts';
import { PolylinedbError } from '../store/errors.ts';

// The log is the ordinary #help room, one fixed topic per role, so a review needs
// no table of its own and reaches its leader through the inbox, pd_run and check.
// A session cannot write these rows with send, which takes neither a topic nor #help.
//   mission-review:<record>:<role>   the request, caused by a record of the role above
//   mission-proposal:<review>:<key>  the leader's draft, addressed to a leader above
//   mission-answer:<key>             the one answer, in reply_to of the request
//   mission-change:<key>             a mission changed without an open request
//   mission-ask:<key>                a leader asked for a review without a change
// The last three are records. A record has a JSON body and no reader, and it is
// what asks the roles below. An unanswered request is replaced by a newer one.
// A record without a request starts a round, and its id names the round. An answer
// carries that id on, so a role that moves keeps its place in the round.

type DB = Pick<SqlExecutor,'batch'>;
type Statement = Parameters<DB['batch']>[0][number];
type Principal = { actor: string; session: string };
type Params = Statement['params'];

const topicOf = (role: string) => `'mission-review:'||${role}`;
const records = "send_key GLOB 'mission-[ac]*'";
const conflict = (message: string, details?: unknown) => new PolylinedbError('mission_review_conflict',message,409,details);

const openReview = (r: string) => `(SELECT q.id FROM room_messages q
  WHERE q.id=(SELECT max(id) FROM room_messages WHERE project=${r}.project AND topic=${topicOf(r+'.role')} AND send_key GLOB 'mission-review:*')
  AND NOT EXISTS (SELECT 1 FROM room_messages s WHERE s.project=q.project AND s.topic=q.topic AND s.reply_to=q.id))`;
const proposalFor = (review: string) => `(SELECT max(p.id) FROM room_messages p JOIN room_messages v ON v.id=${review}
  WHERE p.project=v.project AND p.topic=v.topic AND p.send_key GLOB 'mission-proposal:'||v.id||':*')`;

// The round of a record, and the round that the latest request of a role belongs to.
const roundOf = (m: string) => `coalesce(json_extract(${m}.body,'$.round'),${m}.id)`;
const askedRound = (r: string) => `(SELECT ${roundOf('k')} FROM room_messages k WHERE k.id=(SELECT CAST(substr(send_key,16) AS INTEGER) FROM room_messages
  WHERE id=(SELECT max(id) FROM room_messages WHERE project=${r}.project AND topic=${topicOf(r+'.role')} AND send_key GLOB 'mission-review:*')))`;

// A vacant role, or one whose leader is paused, is reviewed by the nearest
// leader above that works. Without this, one stopped role would end the round.
const responders = `climb(target,role,depth) AS (
    SELECT role,role,0 FROM board_roles WHERE project=?
    UNION ALL SELECT c.target,r.parent,c.depth+1 FROM climb c JOIN board_roles r ON r.role=c.role
      WHERE r.project=? AND r.parent IS NOT NULL
  ), responders(role,agent,distance) AS (
    SELECT c.target,l.leader,min(c.depth) FROM climb c JOIN board_leads l ON l.role=c.role
      JOIN agent_tags a ON a.id=l.leader
      JOIN room_members h ON h.project=l.project AND h.room='#help' AND h.agent=l.leader
      WHERE l.project=? AND l.leader NOT IN (SELECT agent FROM retired_agents)
        AND NOT coalesce(a.status,'') GLOB char(10)||'休止中[：:]*'
      GROUP BY c.target)`;

const japanese = (project: string) => `coalesce((SELECT language FROM board_settings WHERE project=${project}),'ja')='ja'`;

// Runs before the mission is replaced, in the same batch, so the record holds the former text.
export function changeRecord(change: { project: string; role: string; key: string; mission: string; reason?: string; owner?: boolean;
  approval?: { words: string; at: number };
  writer: string; writerParams: Params; cte?: string; cteParams?: Params; guard: string; guardParams: Params }): Statement {
  return {
    sql: `${change.cte ?? ''}
      INSERT INTO room_messages(project,room,topic,reply_to,kind,send_key,writer,body,sent_at,urgency)
      SELECT project,'#help',${topicOf('role')},review,'notice',
        CASE WHEN review IS NULL THEN 'mission-change:' ELSE 'mission-answer:' END||?,writer,
        json_object('outcome','changed','reason',?,'before',mission,'after',?,'owner',?,
          'approval',json(?),'round',CASE WHEN review IS NOT NULL THEN round END),?,'break'
      FROM (SELECT b.*,${openReview('b')} AS review,${askedRound('b')} AS round,${change.writer} AS writer FROM board_roles b WHERE b.project=? AND b.role=?)
      WHERE writer IS NOT NULL AND mission IS NOT ? AND ${change.guard}`,
    params: [...change.cteParams ?? [],change.key,change.reason ?? null,change.mission,Number(!!change.owner),
      JSON.stringify(change.approval ?? null),Date.now(),
      ...change.writerParams,change.project,change.role,change.mission,...change.guardParams],
  };
}

// Asks the children of the role that wrote the record. After a kept mission, a
// child that the same round already asked, before it moved here, is not asked again.
function request(where: string, params: Params): Statement {
  const reason = "json_extract(m.body,'$.reason')", outcome = "json_extract(m.body,'$.outcome')";
  return {
    sql: `INSERT INTO room_messages(project,room,topic,kind,send_key,writer,body,sent_at,urgency)
      SELECT c.project,'#help',${topicOf('c.role')},'request','mission-review:'||m.id||':'||c.role,m.writer,
        CASE WHEN ${japanese('c.project')} THEN
          'ロール「'||c.role||'」のミッションを見直してください。上の「'||p.role||'」'||
          CASE ${outcome} WHEN 'changed' THEN 'のミッションが変わりました。' WHEN 'kept' THEN 'は変更なしと答えました。' ELSE 'からの見直しの依頼です。' END||
          coalesce('理由：'||${reason}||'。','')||char(10)||
          '作業の区切りで pd_run の mission_reviews を読み、上からのミッションといまの状況を合わせて考え、team_mission_review で1回だけ答えてください。変えないなら keep、変えるなら propose です。この道具が見えないときは、request_update の declined が「変更なし」の答えになります。任されている範囲は広がりません。'
        ELSE 'Review the mission of role "'||c.role||'". Role "'||p.role||'" above it '||
          CASE ${outcome} WHEN 'changed' THEN 'has a new mission.' WHEN 'kept' THEN 'keeps its mission.' ELSE 'asks for a review.' END||
          coalesce(' Reason: '||${reason}||'.','')||char(10)||
          'At your next break read mission_reviews in pd_run, weigh the missions above against the current state, and answer once with team_mission_review: keep, or propose a new text. If you do not see that tool, request_update with declined answers that the mission stays. This widens no permission.' END,
        ?,'break'
      FROM room_messages m JOIN board_roles p ON p.project=m.project AND m.topic=${topicOf('p.role')}
        JOIN board_roles c ON c.project=p.project AND c.parent=p.role
      WHERE (${outcome}='changed' OR ${askedRound('c')} IS NOT ${roundOf('m')}) AND ${where} RETURNING substr(topic,16) AS role`,
    params: [Date.now(),...params],
  };
}

// The request looks for the record by its key. A batch that wrote no record asks nobody.
export function passDown(project: string, key: string): Statement[] {
  return [request('m.send_key IN (?,?,?)',['mission-answer:'+key,'mission-change:'+key,'mission-ask:'+key]),...deliverReviews(project,false)];
}

// Puts each open request, or its draft, in the inbox of the one leader who has
// to act, and closes every other copy. Whatever changes a leader runs this in the
// same batch. Else the former leader keeps a request it may no longer answer, and
// the new one never hears of it. With no working leader the last copy stays.
// A copy that its reader declined without the right to answer comes back only when
// a leader changes, since an answer elsewhere gives that reader no new right.
export function deliverReviews(project: string, leaderChanged = true): Statement[] {
  const current = `WITH RECURSIVE ${responders}, current(message,role,reader) AS (
      SELECT coalesce(r.proposal,r.review),r.role,s.agent FROM (
        SELECT b.role,b.parent,${openReview('b')} AS review,${proposalFor(openReview('b'))} AS proposal FROM board_roles b WHERE b.project=?) r
      LEFT JOIN responders s ON s.role=CASE WHEN r.proposal IS NULL THEN r.role ELSE r.parent END
      WHERE r.review IS NOT NULL)`;
  const scope = [project,project,project,project];
  return [{
    // Done means the reader acted. A copy that a newer request replaced, or that
    // moved to another leader, goes back to no state, as a withdrawal does.
    sql: `${current}
      UPDATE room_delivery SET expected=NULL,state=(SELECT CASE WHEN m.id NOT IN (SELECT message FROM current)
            AND EXISTS (SELECT 1 FROM board_roles b WHERE b.project=m.project AND m.topic=${topicOf('b.role')})
            AND NOT EXISTS (SELECT 1 FROM room_messages n WHERE n.project=m.project AND n.topic=m.topic AND n.id>m.id AND n.send_key GLOB 'mission-review:*')
          THEN 'done' END FROM room_messages m WHERE m.id=room_delivery.message)
      WHERE project=? AND state IN ('delivered','started')
        AND message IN (SELECT id FROM room_messages WHERE project=? AND kind='request' AND topic GLOB 'mission-review:*')
        AND NOT EXISTS (SELECT 1 FROM current c WHERE c.message=room_delivery.message AND coalesce(c.reader,room_delivery.reader)=room_delivery.reader)`,
    params: [...scope,project,project],
  },{
    sql: `${current}
      INSERT INTO room_delivery(project,room,message,reader,addressed,state)
      SELECT ?,'#help',message,reader,1,'delivered' FROM current WHERE reader IS NOT NULL
      ON CONFLICT(message,reader) DO UPDATE SET addressed=1,state='delivered',expected=NULL,read_at=NULL
        WHERE room_delivery.state IS NULL OR room_delivery.state NOT IN ('delivered','started'${leaderChanged ? '' : ",'declined'"})`,
    params: [...scope,project],
  }];
}

const lineage = `lineage(role) AS (SELECT ? UNION SELECT r.parent FROM board_roles r JOIN lineage l ON r.role=l.role WHERE r.project=? AND r.parent IS NOT NULL)`;
const leads = 'SELECT role FROM current_managers WHERE project=? AND actor=? AND session_id=?';

// Whether a session, bound as actor and session ID, may answer the review or the
// draft in row m. An agent can hold a copy that its session cannot answer: it
// registered again under its name, or it left the role and nobody took over.
export const mayAnswer = (m: string) => `EXISTS (WITH RECURSIVE line(role) AS (SELECT substr(${m}.topic,16)
    UNION SELECT r.parent FROM board_roles r JOIN line l ON r.role=l.role WHERE r.project=${m}.project AND r.parent IS NOT NULL)
  SELECT 1 FROM current_managers c JOIN line l ON l.role=c.role WHERE c.project=${m}.project AND c.actor=? AND c.session_id=?)`;

// The owner's words as an agent reported them, and when they were said.
export type Approval = { words: string; at: number };

export type ReviewRow = {
  role: string; parent: string | null; mission: string | null; leader: string | null; paused: boolean;
  // The open request, its draft if there is one, and who has to act on it.
  review: number | null; proposal: number | null; asked: number | null; waiting_for: string[];
  last: { outcome: 'changed' | 'kept'; reason: string | null; before: string | null; after: string | null; at: number; by: string | null; approval: Approval | null } | null;
  // The record that last asked the roles below, its round, and the round in which this role was last asked.
  record: number | null; round: number | null; asked_round: number | null;
};

// Who was asked and who answered follows from the log. There is no stored round to fall out of step.
export async function missionReviews(db: DB, project: string): Promise<ReviewRow[]> {
  const [result] = await db.batch([{
    sql: `SELECT b.role,b.parent,b.mission,a.name AS leader,
        coalesce(a.status,'') GLOB char(10)||'休止中[：:]*' AS paused,
        ${askedRound('b')} AS asked_round,q.sent_at AS asked,
        ${openReview('b')} AS review,${proposalFor(openReview('b'))} AS proposal,
        k.id AS record,CASE WHEN k.id IS NOT NULL THEN ${roundOf('k')} END AS round,
        last.body AS last,last.sent_at AS answered_at,w.name AS writer,
        (SELECT json_group_array(t.name) FROM room_delivery d JOIN agent_tags t ON t.id=d.reader
          WHERE d.message=coalesce(${proposalFor(openReview('b'))},${openReview('b')}) AND d.state IN ('delivered','started')) AS waiting_for
      FROM board_roles b JOIN board_leads l ON l.project=b.project AND l.role=b.role
      LEFT JOIN agent_tags a ON a.id=l.leader
      LEFT JOIN room_messages q ON q.id=(SELECT max(id) FROM room_messages WHERE project=b.project AND topic=${topicOf('b.role')} AND send_key GLOB 'mission-review:*')
      LEFT JOIN room_messages k ON k.id=(SELECT max(id) FROM room_messages WHERE project=b.project AND topic=${topicOf('b.role')} AND ${records})
      LEFT JOIN room_messages last ON last.id=(SELECT max(id) FROM room_messages WHERE project=b.project AND topic=${topicOf('b.role')}
        AND ${records} AND send_key NOT GLOB 'mission-ask:*')
      LEFT JOIN agent_tags w ON w.id=last.writer
      WHERE b.project=? ORDER BY b.role`,
    params: [project],
  }]);
  return result.rows.map(row=>{
    const last = row.last===null ? null : JSON.parse(String(row.last));
    return {role:String(row.role),parent:row.parent as string | null,mission:row.mission as string | null,
      leader:row.leader as string | null,paused:!!row.paused,
      review:row.review as number | null,proposal:row.proposal as number | null,asked:row.asked as number | null,
      waiting_for:JSON.parse(String(row.waiting_for)),
      last:last && {outcome:last.outcome,reason:last.reason ?? null,before:last.before ?? null,after:last.after ?? null,
        at:Number(row.answered_at),by:last.owner ? null : row.writer as string | null,approval:last.approval ?? null},
      record:row.record as number | null,round:row.round as number | null,asked_round:row.asked_round as number | null};
  });
}

// waiting: nobody answered. proposed: a leader above has the draft. later: the
// role above has to answer first. A role that came below its parent after the
// round is left out, because nobody asked it and nobody will before the next one.
export function roundBelow(rows: readonly ReviewRow[], top: string) {
  const round: {row: ReviewRow; state: 'waiting' | 'proposed' | 'answered' | 'later'}[] = [];
  const walk = (above: ReviewRow, passed: boolean) => {
    for (const row of rows) if (row.parent===above.role) {
      const state = row.proposal!==null ? 'proposed' : row.review!==null ? 'waiting' : !passed ? 'later'
        : row.asked_round===above.round ? 'answered' : null;
      if (state===null) continue;
      round.push({row,state});
      walk(row,state==='answered');
    }
  };
  const start = rows.find(row=>row.role===top);
  if (start && start.record!==null) walk(start,start.review===null);
  return round;
}

// A merge can leave a role behind: its former parent had not passed the round on,
// and its new parent already has. Returns who has to ask whom after the merge.
export function askAfterMerge(rows: readonly ReviewRow[], source: string, destination: string) {
  const byRole = new Map(rows.map(row=>[row.role,row]));
  const state = (row: ReviewRow): 'pending' | 'passed' | 'left out' => {
    if (row.review!==null) return 'pending';
    const parent = row.parent===null ? undefined : byRole.get(row.parent);
    if (parent && state(parent)==='pending') return 'pending';
    if (row.record===null) return 'left out';
    const same = !parent || parent.record===null || row.asked_round===parent.round || row.record>parent.record;
    return same ? 'passed' : 'left out';
  };
  const merged = byRole.get(source);
  if (!merged || state(merged)!=='pending') return null;
  let asked = rows.filter(row=>row.parent===source);
  // A role above that the round left out is asked first, and its answer reaches the moved roles.
  for (let above = byRole.get(destination); above && asked.length; above = above.parent===null ? undefined : byRole.get(above.parent)) {
    const reached = state(above);
    if (reached==='pending') return null;
    if (reached==='passed') return {record:above.record!,roles:asked.filter(row=>row.review===null).map(row=>row.role)};
    asked = [above];
  }
  return null;
}

export const askRoles = (project: string, move: string, record: number, roles: readonly string[]): Statement =>
  request('m.project=? AND m.id=? AND c.role IN (SELECT value FROM json_each(?)) AND EXISTS (SELECT 1 FROM team_moves WHERE token=?)',
    [project,record,JSON.stringify(roles),move]);

// What a session has to answer, with the missions from the top down to the role
// above, and what is still open below it. Draft texts are among its requests.
export async function reviewContext(db: DB, project: string, led: readonly string[], agent: string) {
  const rows = await missionReviews(db,project);
  const byRole = new Map(rows.map(row=>[row.role,row]));
  const above = (row: ReviewRow): ReviewRow[] => {
    const parent = row.parent===null ? undefined : byRole.get(row.parent);
    return parent ? [...above(parent),parent] : [];
  };
  const open = rows.filter(row=>row.review!==null);
  const mine = (row: ReviewRow) => row.proposal===null && (led.includes(row.role) || row.waiting_for.includes(agent));
  const answer = open.filter(mine).map(row=>({role:row.role,message:row.review,asked:row.asked,mission:row.mission,
    missions_above:above(row).map(({role,mission})=>({role,mission}))}));
  const below = open.filter(row=>!mine(row) && above(row).some(r=>led.includes(r.role)))
    .map(({role,review,proposal,leader,paused,waiting_for,asked})=>({role,message:review,asked,leader,paused,waiting_for,
      ...(proposal ? {proposal} : {})}));
  return {...(answer.length ? {mission_reviews:answer} : {}),...(below.length ? {mission_reviews_below:below} : {})};
}

// Finishing the message is not an answer. Without this check a leader could
// close the request and the round would stop there without anyone noticing.
export async function requireAnswered(db: DB, agent: number, messages: readonly number[]) {
  const [open] = await db.batch([{
    sql: `SELECT d.message FROM room_delivery d JOIN room_messages m ON m.id=d.message
      JOIN board_roles b ON b.project=m.project AND m.topic=${topicOf('b.role')}
      WHERE d.reader=? AND d.state IN ('delivered','started') AND d.message IN (SELECT value FROM json_each(?)) ORDER BY d.message`,
    params: [agent,JSON.stringify(messages)],
  }]);
  if (open.rows.length) throw conflict('Answer mission review #'+open.rows.map(r=>r.message).join(', #')+
    ' with team_mission_review (keep or propose), or approve a draft with team_role_update. That closes the request.'+
    ' Without those tools, or if this session may not answer, use request_update with declined: it keeps the mission, or closes only your copy.');
}

// Declining a review or a draft says that the mission stays, so the round goes on.
// From a session that may not answer, it closes that agent's copy and records
// nothing, and the review stays open for the leaders above. The statements follow
// the update of the deliveries in its batch, and do nothing if it changed none.
export async function keepDeclined(db: DB, project: string, who: Principal, agent: number, messages: readonly number[]): Promise<Statement[]> {
  const reviews = "project=? AND id IN (SELECT value FROM json_each(?)) AND send_key GLOB 'mission-[rp]*'";
  const named = [project,JSON.stringify(messages)];
  const [found] = await db.batch([{sql:`SELECT id FROM room_messages WHERE ${reviews} ORDER BY id`,params:named}]);
  if (!found.rows.length) return [];
  const key = crypto.randomUUID()+':';
  return [{
    sql: `INSERT INTO room_messages(project,room,topic,reply_to,kind,send_key,writer,body,sent_at,urgency)
      SELECT m.project,'#help',m.topic,m.review,'notice','mission-answer:'||?||m.id,?,
        json_object('outcome','kept','round',${askedRound('b')}),?,'break'
      FROM (SELECT id,project,topic,CASE WHEN send_key GLOB 'mission-proposal:*' THEN CAST(substr(send_key,18) AS INTEGER) ELSE id END AS review
          FROM room_messages WHERE ${reviews}) m
        JOIN board_roles b ON b.project=m.project AND m.topic=${topicOf('b.role')}
      WHERE changes()>0 AND ${openReview('b')}=m.review AND ${mayAnswer('m')} RETURNING substr(topic,16) AS role`,
    params: [key,agent,Date.now(),...named,who.actor,who.session],
  },...found.rows.flatMap(row=>passDown(project,key+row.id))];
}

type Review = { action: string; role?: string; message?: number; mission?: string; reason?: string };

export async function missionReview(db: DB, project: string, who: Principal, id: number, input: Review) {
  const rows = await missionReviews(db,project);
  const [managed] = await db.batch([{sql:leads,params:[project,who.actor,who.session]}]);
  const led = new Set(managed.rows.map(row=>String(row.role)));
  const key = crypto.randomUUID();
  const own = [project,who.actor,who.session];
  const below = (role: string): ReviewRow[] => rows.filter(r=>r.parent===role).flatMap(r=>[r,...below(r.role)]);
  const record = (role: string, prefix: string, review: number | null, body: unknown, guard: string, params: Params): Statement => ({
    sql: `WITH RECURSIVE ${lineage}
      INSERT INTO room_messages(project,room,topic,reply_to,kind,send_key,writer,body,sent_at,urgency)
      SELECT b.project,'#help',${topicOf('b.role')},?,'notice',?,?,json_set(?,'$.round',CASE WHEN ${openReview('b')} IS NOT NULL THEN ${askedRound('b')} END),?,'break' FROM board_roles b
      WHERE b.project=? AND b.role=? AND ${openReview('b')} IS ? AND ${guard} RETURNING id`,
    params: [role,project,review,prefix+key,id,JSON.stringify(body),Date.now(),project,role,review,...params],
  });

  if (input.action==='ask') {
    const role = rows.find(r=>r.role===input.role);
    if (!role || !led.has(role.role)) throw conflict('Only the current leader of a role, in the session that joined it, can ask the roles below it.');
    if (role.review!==null) throw conflict('Answer mission review #'+role.review+' of '+role.role+' first. The answer asks the roles below.');
    const open = below(role.role).filter(r=>r.review!==null);
    if (open.length) throw conflict('A round is still open. Waiting for '+open.map(r=>r.role+' (#'+r.review+')').join(', ')+'.',{open:open.map(r=>r.role)});
    if (!below(role.role).length) throw conflict(role.role+' has no role below it.');
    const [saved,asked] = await db.batch([
      record(role.role,'mission-ask:',null,{outcome:'asked',reason:input.reason},
        `b.role IN (${leads}) AND NOT EXISTS (
          WITH RECURSIVE below(role) AS (SELECT b.role UNION SELECT r.role FROM board_roles r JOIN below d ON r.parent=d.role WHERE r.project=b.project)
          SELECT 1 FROM board_roles r JOIN below d ON d.role=r.role WHERE r.project=b.project AND ${openReview('r')} IS NOT NULL)`,own),
      ...passDown(project,key)]);
    if (!saved.rows.length) throw conflict('The leader or the open reviews changed. Read pd_run again.');
    return {action:'ask',role:role.role,asked:asked.rows.map(r=>r.role)};
  }

  const [found] = await db.batch([{
    sql:`SELECT b.role,EXISTS(SELECT 1 FROM room_messages s WHERE s.project=m.project AND s.topic=m.topic AND s.reply_to=m.id) AS answered
      FROM room_messages m JOIN board_roles b ON b.project=m.project AND m.topic=${topicOf('b.role')}
      WHERE m.project=? AND m.id=? AND m.send_key GLOB 'mission-review:*'`,params:[project,input.message!],
  }]);
  const role = rows.find(r=>r.role===found.rows[0]?.role);
  if (!role) throw conflict('That message is not a mission review. Use the message number from mission_reviews in pd_run.');
  if (found.rows[0].answered) throw conflict('Mission review #'+input.message+' of '+role.role+' is already answered.');
  if (role.review!==input.message) throw conflict('A newer mission review #'+role.review+' of '+role.role+' replaced this one. Read the missions above again.');

  if (input.action==='keep') {
    const [saved,asked] = await db.batch([
      record(role.role,'mission-answer:',role.review,{outcome:'kept',reason:input.reason},
        `EXISTS (SELECT 1 FROM lineage WHERE role IN (${leads}))`,own),
      ...passDown(project,key)]);
    if (!saved.rows.length) throw conflict('Only the leader of '+role.role+' or of a role above it can answer, in the session that joined. To close your copy, use request_update with declined.');
    return {action:'keep',role:role.role,asked:asked.rows.map(r=>r.role)};
  }

  const mission = input.mission!;
  if (mission===role.mission) throw conflict('The text is the current mission. Use action keep.');
  if (!led.has(role.role)) throw conflict('Only the leader of '+role.role+' proposes its mission. A leader above writes it with team_role_update.');
  // A bound number reads as a float inside text, so the number goes in as text.
  const number = String(role.review), draft = 'mission-proposal:'+number+':'+key;
  const [saved,,,sent] = await db.batch([{
    sql:`INSERT INTO room_messages(project,room,topic,kind,send_key,writer,body,sent_at,urgency)
      SELECT b.project,'#help',${topicOf('b.role')},'request',?,?,
        CASE WHEN ${japanese('b.project')} THEN
          'ロール「'||b.role||'」のミッションの変更案です。理由：'||?||char(10)||'よければ team_role_update で書き換えてください。変えないなら、team_mission_review の keep で #'||?||' に答えてください。'||char(10)||char(10)||?
        ELSE 'Draft mission for role "'||b.role||'". Reason: '||?||char(10)||'Write it with team_role_update, or answer #'||?||' with team_mission_review keep.'||char(10)||char(10)||? END,
        ?,'break' FROM board_roles b
      WHERE b.project=? AND b.role=? AND ${openReview('b')} IS ? AND b.role IN (${leads}) RETURNING id`,
    params:[draft,id,input.reason!,number,mission,input.reason!,number,mission,Date.now(),project,role.role,role.review,...own],
  },...deliverReviews(project),{
    sql:`SELECT a.name FROM room_messages m JOIN room_delivery d ON d.message=m.id AND d.state='delivered' JOIN agent_tags a ON a.id=d.reader WHERE m.send_key=?`,
    params:[draft],
  }]);
  if (!saved.rows.length) throw conflict('The leader or the review changed. Read pd_run again.');
  return {action:'propose',role:role.role,proposal:saved.rows[0].id,sent_to:sent.rows[0]?.name ?? null};
}

// Former and new texts stay in the log, so a reader can compare them after the review.
export type ReviewEntry = { outcome: 'changed' | 'kept' | 'asked'; reason?: string | null; before?: string | null; after?: string | null; at: number; by: string | null; approval?: Approval | null };

export async function reviewHistory(db: DB, project: string, role: string): Promise<ReviewEntry[]> {
  const [result] = await db.batch([{
    sql: `SELECT m.body,m.sent_at,a.name AS writer FROM room_messages m JOIN agent_tags a ON a.id=m.writer
      WHERE m.project=? AND m.topic=${topicOf('?')} AND m.${records} ORDER BY m.id DESC LIMIT 6`,
    params: [project,role],
  }]);
  return result.rows.map(row=>{
    const record = JSON.parse(String(row.body));
    return {outcome:record.outcome,reason:record.reason,
      before:record.before,after:record.after,
      at:Number(row.sent_at),by:record.owner ? null : String(row.writer),approval:record.approval ?? null};
  });
}
