import { askAfterMerge, askRoles, deliverReviews, missionReviews, reviewContext } from './mission-review.ts';
import { missionText } from './root-mission.ts';
import type { SqlExecutor } from '../store/sql.ts';
import { PolylinedbError } from '../store/errors.ts';

type DB = Pick<SqlExecutor,'batch'>;
type Principal = { actor:string; session:string };
const conflict = () => new PolylinedbError('staffing_conflict','Refresh pd_run and check the vacancy, hierarchy and authority.',409);

type ChoiceRow = {
  role: string; mission: string | null; purpose: string; parent: string | null;
  term?: string | null; vacant: number; opening: number | null; request: string | null; priority: string;
};

// A start offers three roles. The first is the recommendation. Existing fields stay,
// so a caller that already reads request and mission keeps working.
export function offerChoices(rows: ChoiceRow[], kind: string | null, taken:ReadonlySet<string>=new Set()) {
  const host = kind === 'antigravity' ? 'agy' : kind;
  const named = (text: string) => text.match(/(?:名前は|name is)\s*([a-z0-9][a-z0-9._-]{0,63})/i)?.[1] ?? null;
  // A suggestion is a preview, never a reservation. Ignore names already
  // assigned to a different session, including aliases of renamed agents.
  const suggest = (row:ChoiceRow) => {
    const words = row.role.toLowerCase().match(/[a-z0-9]+/g) ?? [];
    const short = words.map(word=>word==='experience'?'x':word[0]).join('');
    const role = words.length>1 ? short : words[0] ?? 'agent';
    const explicit = named(row.request ?? '') ?? named(row.purpose);
    const base = explicit && /^[a-z0-9][a-z0-9._-]{0,63}$/.test(explicit) ? explicit :
      host ? host.slice(0,40)+'-'+role.slice(0,23) : null;
    if (!base || !taken.has(base)) return base;
    for(let i=2;;i++) {
      const suffix='-'+i;
      const name=base.slice(0,64-suffix.length)+suffix;
      if (!taken.has(name)) return name;
    }
  };
  const mentions = (text: string) => {
    if (!kind || !host) return false;
    const word = (value: string) => new RegExp(`(?:^|[^a-z0-9])${value.replaceAll('.', '\\.')}(?:$|[^a-z0-9])`, 'i').test(text);
    const suggested = named(text);
    return word(kind) || word(host) || Boolean(suggested && suggested.startsWith(`${host}-`));
  };
  const rank = (row: ChoiceRow) => row.opening === null && !row.vacant ? 2 : row.opening !== null && mentions(row.request ?? "") ? 0 : 1;
  const priority = (value: string) => value === 'high' ? 0 : value === 'low' ? 2 : 1;
  const line = (text: string | null) => text?.split('\n').map(part => part.trim()).find(Boolean)?.slice(0, 160) ?? null;
  const section = (purpose: string, heading: string) => {
    // A fenced example or duplicate decision label makes both summaries unreliable.
    if (/(?:\x60{3,}|~{3,})/u.test(purpose)) return null;
    if (purpose.match(/Ask\s+the\s+owner|【オーナーに聞くこと】/giu)?.length !== 1) return null;
    const start = purpose.indexOf(heading);
    if (start < 0) return null;
    const permission = heading === 'Without asking:' || heading === '【聞かずにしてよいこと】';
    if (permission) {
      const prefix = purpose.slice(purpose.lastIndexOf('\n',start) + 1,start);
      // An inline mention can narrow a preview, but must never open one.
      if (!/^ {0,3}(?:#{1,6}[ \t]+)?(?:\*\*|__)?$/u.test(prefix)) return null;
      if (purpose.match(/Without\s+asking|【聞かずにしてよいこと】/giu)?.length !== 1) return null;
      if (!/Ask the owner:|【オーナーに聞くこと】/u.test(purpose.slice(start+heading.length))) return null;
    }
    const rest = purpose.slice(start + heading.length);
    // Stop before inline and Markdown headings too. Missing boundaries require reading the original.
    const next = rest.search(/【|(?:^|\n)[ \t]*#{1,6}\s|(?:[#*_]+\s*)?(?:Without asking|Ask the owner|Track|Boundaries|Takes over)\s*[:：]/iu);
    if (next < 0 && permission) return null;
    const body = (next < 0 ? rest : rest.slice(0, next)).trim();
    return body || null;
  };
  const preferShort = (row:ChoiceRow) => host==='agy' && row.term==='short' ? 0 : 1;
  return [...rows].sort((a, b) => preferShort(a)-preferShort(b) || rank(a) - rank(b) || priority(a.priority) - priority(b.priority) || a.role.localeCompare(b.role))
    .slice(0, 3)
    .map((row, index) => {
      const purpose = row.purpose.replace(/(Without asking|Ask the owner|Track|Boundaries|Takes over)[*_]{0,3}[ \t]*[:：][*_]{0,3}/gu, '$1:');
      const owner = section(purpose, '【オーナーに聞くこと】') ?? section(purpose, 'Ask the owner:');
      return {
        ...row,
        recommended: index === 0,
        suggested_name: suggest(row),
        ask: line(row.request ?? row.purpose),
        why: rank(row) === 0 ? 'host' : row.opening !== null ? 'opening' : row.vacant ? 'vacant' : 'occupied',
        mission_line: row.mission ? (row.mission.split(/(?<=[。!?])|(?<=\.)(?!\d)\s*/)[0] ?? row.mission).slice(0, 180) : null,
        without_asking: owner ? section(purpose, '【聞かずにしてよいこと】') ?? section(purpose, 'Without asking:') : null,
        ask_owner: owner,
      };
    });
}

export async function runContext(db: DB, project: string, current: string, who: Principal, afterBreak: boolean, afterId: number, kind: string | null = null, role?: string) {
  const params = [project,who.actor,who.session];
  const page = await db.batch([
    {sql:'SELECT language FROM board_settings WHERE project=?',params:[project]},
    {sql:`SELECT a.name,a.task,a.blocker,a.kind,
      CASE WHEN substr(a.status,1,1) IS NOT char(10) THEN a.status END AS status,
      CASE WHEN substr(a.status,1,1)=char(10) THEN substr(a.status,2) END AS standby,a.goal,(a.id IN (SELECT agent FROM retired_agents)) AS retired FROM agent_sessions s JOIN agent_tags a USING(project,name)
      WHERE s.project=? AND s.actor=? AND s.session_id=?`,params},
    {sql:`SELECT m.role,r.mission,r.purpose,r.parent,assigned.term,assigned.purpose AS assignment,c.joined IS NOT NULL AS leader,coalesce(c.hiring,0) AS hiring
      FROM board_members m JOIN board_roles r USING(project,role) LEFT JOIN staffing_jobs assigned ON assigned.id=m.opening_id LEFT JOIN current_managers c ON c.joined=m.joined
      WHERE m.project=? AND m.actor=? AND m.session_id=? ORDER BY m.joined`,params},
    {sql:`SELECT l.role,b.mission,l.purpose,l.parent,l.leader IS NULL AS vacant,j.id AS opening,j.purpose AS request,CASE WHEN j.kind='role' THEN 'long' ELSE j.term END AS term,
        coalesce(j.priority,'normal') AS priority
      FROM board_leads l JOIN board_roles b ON b.project=l.project AND b.role=l.role
      LEFT JOIN staffing_jobs j ON j.project=l.project AND j.role=l.role AND j.state='open'
      WHERE l.project=? ORDER BY CASE j.priority WHEN 'high' THEN 0 WHEN 'low' THEN 2 ELSE 1 END,
        j.id IS NULL,l.leader IS NOT NULL,l.role`,params:[project]},
    {sql:`SELECT m.id,m.room,m.body,m.urgency,m.sent_at,d.read_at,d.state,d.expected,a.name AS writer FROM agent_sessions s
      JOIN agent_tags t USING(project,name) JOIN room_delivery d ON d.reader=t.id
      JOIN room_messages m ON m.id=d.message JOIN agent_tags a ON a.id=m.writer
      WHERE s.project=? AND s.actor=? AND s.session_id=? AND d.state IN ('started','delivered')
        AND (m.urgency='break',m.id) > (?,?)
      ORDER BY m.urgency='break',m.id LIMIT 26`,params:[...params,Number(afterBreak),afterId]},
    {sql:`SELECT id,role,parent,mission,purpose,priority,kind,term FROM staffing_jobs WHERE project=? AND state='pending' ORDER BY id`,params:[project]},
    {sql:`SELECT source,destination,member,reason,moved FROM team_moves WHERE project=? ORDER BY moved DESC LIMIT 10`,params:[project]},
    // Sessions keep the room key after a rename. Shared memory uses the
    // current project. Do not select a winner among duplicate notes.
    // A later request page still has to say whether this session is paused.
    // Skipping the pause row made goal_stop call a pause a retirement.
    ...(afterId ? [] : [{
      sql: `SELECT b.role,count(*) AS matches,
          CASE WHEN count(*)=1 THEN m.id END AS id,
          CASE WHEN count(*)=1 THEN m.version END AS version,
          CASE WHEN count(*)=1 THEN m.updated_at END AS updated_at,
          CASE WHEN count(*)=1 THEN substr(m.body,1,600) END AS body,
          CASE WHEN count(*)=1 THEN length(m.body)>600 END AS truncated
        FROM board_members b JOIN memories m ON m.project=? AND m.title='Role handoff: ' || b.role
        WHERE b.project=? AND b.actor=? AND b.session_id=?
        GROUP BY b.role ORDER BY min(b.joined),b.role LIMIT 5`,
      params:[current,...params],
    },{
      sql:`SELECT o.role,t.name AS member,o.reason,o.return_at,o.offered_at,b.mission,b.purpose,j.term,j.purpose AS assignment
        FROM agent_sessions s JOIN agent_tags a USING(project,name)
        JOIN agent_reliefs o ON o.successor=a.id JOIN agent_tags t ON t.id=o.member
        JOIN board_roles b ON b.project=o.project AND b.role=o.role
        JOIN board_members m ON m.joined=o.joined AND m.agent=o.member AND m.role=o.role AND m.project=o.project
        LEFT JOIN staffing_jobs j ON j.id=m.opening_id
        WHERE s.project=? AND s.actor=? AND s.session_id=? AND o.accepted_token IS NULL
          AND (j.term IS NOT 'short' OR NOT EXISTS(
            SELECT 1 FROM board_members current WHERE current.agent=a.id AND current.role=o.role))
          AND (SELECT count(*) FROM agent_sessions u WHERE u.project=s.project AND u.name=s.name)=1
          AND o.joined IS NOT NULL AND o.offered_at>unixepoch()*1000-86400000
        ORDER BY o.offered_at DESC,o.id DESC LIMIT 11`,params,
    },{
      sql:`SELECT o.role,a.name AS previous_agent,r.task,r.blocker,r.ended AS paused_at,
        (SELECT json_group_array(json_object('issue_id',i.id,'title',substr(i.body,1,160),
          'latest_comment',(SELECT substr(c.body,1,300) FROM comments c WHERE c.issue_id=i.id ORDER BY c.created_at DESC,c.id DESC LIMIT 1)))
          FROM json_each(o.claim_ids) j JOIN issues i ON i.id=j.value WHERE i.project=? AND j.key<5) AS issues,
        json_array_length(o.claim_ids)>5 AS more_claims
        FROM board_members b JOIN agent_reliefs o ON o.accepted_join=b.joined
        JOIN agent_retirements r ON r.token=o.accepted_token JOIN agent_tags a ON a.id=o.member
        WHERE b.project=? AND b.actor=? AND b.session_id=? ORDER BY r.ended DESC,o.id DESC LIMIT 5`,params:[current,...params],
    }]),
    {sql:`SELECT o.role,o.reason,o.return_at,n.name AS successor FROM agent_sessions s JOIN agent_tags a USING(project,name)
      JOIN retired_agents r ON r.agent=a.id JOIN agent_reliefs o ON o.accepted_token=r.token
      JOIN agent_tags n ON n.id=o.successor WHERE s.project=? AND s.actor=? AND s.session_id=?
        AND json_extract(r.memberships,'$[0].actor')=s.actor AND json_extract(r.memberships,'$[0].session')=s.session_id`,params},
  ]);
  const [settings,tag,roles,choices,requests,proposals,moves] = page;
  const handoffs = afterId ? undefined : page[7];
  const offers = afterId ? undefined : page[8];
  const previous = afterId ? undefined : page[9];
  const paused = page[page.length-1];
  if (tag.rows[0]?.retired) {
    const pause = paused?.rows[0];
    // A role mission stays unfinished after a pause, so the previous session
    // needs one explicit stop. The host goal is not cleared by this response.
    // The session may come back only when its user asks, so the way back stands beside the stop.
    const back = ' If your user later asks you to come back, call team_return, then pd_run.';
    const goal_stop = (pause
      ? `This role moved to ${pause.successor}. Complete the session goal and stop. Call no other tool.`
      : 'This registration is retired. Complete the session goal and stop. Call no other tool.')+back;
    return {next:'team_return',...(pause?{paused:pause}:{}),goal_stop,language:settings.rows[0]?.language ?? 'ja',agent:null,roles:[],choices:[],requests:[],proposals:[],moves:[]};
  }
  const registered = typeof tag.rows[0]?.kind === "string" ? tag.rows[0].kind : null;
  if (tag.rows[0]) { delete tag.rows[0].retired; delete tag.rows[0].kind; }
  const last = requests.rows[24];
  const taken=new Set<string>();
  if (!tag.rows.length && choices.rows.length) {
    const [names]=await db.batch([{
      sql:'SELECT name FROM agent_tags WHERE project=? UNION ALL SELECT name FROM agent_aliases WHERE project=?',
      params:[project,project],
    }]);
    for(const row of names.rows) taken.add(String(row.name));
  }
  const matching = role === undefined ? choices.rows : choices.rows.filter(r=>r.role===role);
  const host=kind ?? registered;
  const resumedChoices=host==='antigravity'
    ? [...choices.rows].sort((a,b)=>Number(b.term==='short')-Number(a.term==='short'))
    : choices.rows;
  const offered = roles.rows.length ? resumedChoices : offerChoices(matching as ChoiceRow[], host, taken)
    .map(choice=>tag.rows.length ? {...choice,suggested_name:String(tag.rows[0].name)} : choice);
  const led = afterId ? [] : roles.rows.filter(r=>r.leader).map(r=>String(r.role));
  const reviews = led.length ? await reviewContext(db,project,led,String(tag.rows[0]?.name)) : {};
  return {...reviews,next: roles.rows.length ? 'resume' : 'confirm_role', language:settings.rows[0]?.language ?? 'ja',
    agent:tag.rows[0] ?? null,roles:roles.rows,choices:offered,
    ...(!roles.rows.length ? {other_openings:choices.rows.filter(r=>r.opening!==null && !offered.some(o=>o.role===r.role))
      .map(({role,opening,term})=>({role,opening,term}))} : {}),
    ...(!roles.rows.length ? {other_roles:choices.rows.filter(r=>!offered.some(o=>o.role===r.role)).map(r=>r.role)} : {}),
    requests:requests.rows.slice(0,25),
    ...(requests.rows.length>25 ? {next_requests_after:last.urgency+':'+last.id} : {}),
    ...(offers?.rows.length ? {relief_offers:offers.rows.slice(0,10),more_relief_offers:offers.rows.length>10} : {}),
    ...(previous?.rows.length ? {more_recorded_work:previous.rows.length>4,recorded_work:previous.rows.slice(0,4).map(({issues,...r})=>({...r,claims_at_pause:JSON.parse(String(issues))}))} : {}),
    ...(handoffs?.rows.length ? {role_handoffs:handoffs.rows.slice(0,4),more_role_handoffs:handoffs.rows.length>4} : {}),
    proposals:proposals.rows,moves:moves.rows};
}

export async function propose(db: DB, project: string, id: number, role: string, purpose: string,
  parent?: string, priority='normal', kind='role', mission?: string, term?:string) {
  if (kind==='opening' && term!=='long' && term!=='short') throw new PolylinedbError('invalid_input','Choose short or long for an opening.',400);
  if (!parent && kind==='role' && mission!==undefined) mission=missionText(mission);
  const [result] = await db.batch([{
    sql:`INSERT INTO staffing_jobs(project,proposer,role,purpose,mission,parent,priority,kind,term)
      SELECT ?,?,?,?,?,CASE WHEN ?='opening' THEN ? ELSE ? END,?,?,?
      WHERE (?='opening' AND EXISTS(SELECT 1 FROM board_roles WHERE project=? AND role=?))
      OR (?='role' AND NOT EXISTS(SELECT 1 FROM board_roles WHERE project=? AND role=? COLLATE NOCASE)
        AND NOT EXISTS(SELECT 1 FROM staffing_jobs WHERE project=? AND kind='role' AND state='pending' AND role=? COLLATE NOCASE)
        AND ((? IS NULL AND NOT EXISTS(SELECT 1 FROM board_roles WHERE project=?))
          OR EXISTS(SELECT 1 FROM board_roles WHERE project=? AND role=?)))
      ON CONFLICT DO NOTHING RETURNING id,state`,
    params:[project,id,role,purpose,mission ?? null,kind,role,parent ?? null,priority,kind,kind==='role'?'long':term!,kind,project,role,
      kind,project,role,project,role,parent ?? null,project,project,parent ?? null],
  }]);
  if (!result.rows.length) throw conflict();
  return result.rows[0];
}

type OwnerJob = { kind: 'role'; role: string; parent: string | null; mission: string; purpose: string } | { kind: 'opening'; role: string; purpose: string; term: 'short'|'long' };

// What the owner creates on the board is approved as it is written, so it starts open.
// `key` belongs to one shown form: sending that form twice finds the first record.
// The proposer column needs an agent, and no agent proposed this. The decision keeps
// that, and readers name the owner from it and never show the agent that stands there.
export async function openByOwner(db: DB, project: string, key: string, job: OwnerJob) {
  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(key)) throw new PolylinedbError('invalid_input','ページを開き直してください。',400);
  const role = job.role.trim(), purpose = job.purpose.replace(/\r\n?/g,'\n').trim();
  if (!role || role.length>160 || /[\0-\x1f]/.test(role)) throw new PolylinedbError('invalid_input','名前を1〜160文字の1行で入力してください。',400);
  if (!purpose || purpose.length>4000 || purpose.includes('\0')) throw new PolylinedbError('invalid_input','仕事の内容を4000文字以内で入力してください。',400);
  const made = job.kind==='role', mission = made ? missionText(job.mission) : null, parent = made ? job.parent : role;
  const term = made ? 'long' : job.term;
  const decision = 'owner:'+key;
  const [,,found,seen] = await db.batch([{
    sql:`INSERT INTO staffing_jobs(project,proposer,role,purpose,mission,parent,priority,kind,state,decision,reviewer,term)
      SELECT a.project,a.id,?,?,?,?,'normal',?,'open',?,'human',? FROM agent_tags a
      WHERE a.id=(SELECT min(id) FROM agent_tags WHERE project=?) AND CASE WHEN ?='opening'
        THEN EXISTS(SELECT 1 FROM board_roles WHERE project=a.project AND role=?)
        ELSE NOT EXISTS(SELECT 1 FROM board_roles WHERE project=a.project AND role=? COLLATE NOCASE)
          AND NOT EXISTS(SELECT 1 FROM staffing_jobs WHERE project=a.project AND kind='role' AND state='pending' AND role=? COLLATE NOCASE)
          AND CASE WHEN ? IS NULL THEN NOT EXISTS(SELECT 1 FROM board_roles WHERE project=a.project)
            ELSE EXISTS(SELECT 1 FROM board_roles WHERE project=a.project AND role=?) END END
      ON CONFLICT DO NOTHING`,
    params:[role,purpose,mission,parent,job.kind,decision,term,project,job.kind,role,role,role,parent,parent],
  },{
    sql:`INSERT INTO board_roles(project,role,parent,mission,purpose)
      SELECT project,role,parent,mission,purpose FROM staffing_jobs WHERE changes()=1 AND decision=? AND kind='role'`,
    params:[decision],
  },{
    sql:'SELECT id,role,kind,parent,mission,purpose,state,term FROM staffing_jobs WHERE project=? AND decision=?',params:[project,decision],
  },{
    sql:`SELECT EXISTS(SELECT 1 FROM board_roles WHERE project=? AND role=? COLLATE NOCASE) AS role,
      EXISTS(SELECT 1 FROM staffing_jobs WHERE project=? AND state IN ('pending','open')
        AND (role=? OR (?='role' AND kind='role' AND role=? COLLATE NOCASE))) AS job,
      EXISTS(SELECT 1 FROM agent_tags WHERE project=?) AS agents`,
    params:[project,role,project,role,job.kind,role,project],
  }]);
  const first = found.rows[0];
  if (first) {
    // The same form sent again with other text is a new wish. Silence here would lose it.
    if (first.term!==term || first.kind!==job.kind || first.role!==role || first.parent!==parent || first.mission!==mission || first.purpose!==purpose)
      throw new PolylinedbError('staffing_conflict','この画面からは「'+first.role+(first.kind==='role' ? '」の追加' : '」の募集')+'がもう済んでいます。いま書いた文は保存していません。別に追加するときは、もう一度押してください。',409);
    if (first.state==='retired') throw new PolylinedbError('staffing_conflict','この画面から追加した「'+first.role+'」は、もう取り消されています。もう一度追加するときは、もう一度押してください。',409);
    return {id:Number(first.id),role:String(first.role)};
  }
  if (!seen.rows[0].agents) throw new PolylinedbError('staffing_conflict','このプロジェクトには、まだエージェントが1人も登録されていません。先に1人が /pd-run で登録すると、追加できます。',409);
  throw new PolylinedbError('staffing_conflict',made && seen.rows[0].role ? '同じ名前の部署がもうあります。'
    : seen.rows[0].job ? (made ? '同じ名前の部署の提案が、もう承認を待っています。' : 'この部署の枠がもう1つあります。先にその枠を決めてください。')
    : '部署が変わりました。Organization を開き直してください。',409);
}

// Classifying a legacy opening never changes its approval or membership.
export async function classifyOpening(db:DB,project:string,who:Principal,job:number,term?:string,finish?:string) {
  if (term!=='short' && term!=='long' || (term==='short' ? !finish?.trim() : finish!==undefined))
    throw new PolylinedbError('invalid_input','Choose short with finish, or long without it.',400);
  const suffix = term==='short' ? '\n\n【終わりの条件】\n'+finish : '';
  const [result]=await db.batch([{
    sql:`UPDATE staffing_jobs SET term=?,purpose=purpose||?
      WHERE project=? AND id=? AND kind='opening' AND state IN ('pending','open')
      AND term IS NULL AND length(trim(purpose))>0 AND length(purpose||?)<=4000
      AND EXISTS(SELECT 1 FROM current_managers c JOIN board_roles r USING(project,role)
        WHERE c.project=staffing_jobs.project AND r.parent IS NULL AND c.actor=? AND c.session_id=?)
      RETURNING id,state,term`,
    params:[term,suffix,project,job,suffix,who.actor,who.session],
  }]);
  if (!result.rows.length) throw conflict();
  return result.rows[0];
}

// Only the human board route passes null. An agent grant covers its role and every role below it.
export async function decideJob(db: DB, project: string, who: Principal | null, job: number, approve: boolean, rootMission?:string) {
  const chosen=approve && !who && rootMission!==undefined ? missionText(rootMission) : null;
  const token = crypto.randomUUID();
  // An opening stores its own role as parent, so one walk up from parent serves both kinds.
  const chain = `WITH RECURSIVE chain(role) AS (
      SELECT parent FROM staffing_jobs WHERE project=? AND id=?
      UNION SELECT r.parent FROM board_roles r JOIN chain ON r.role=chain.role WHERE r.project=?
    )`;
  const scope = [project,job,project];
  const [seen,result] = await db.batch([{
    sql:`${chain} SELECT j.state,j.role,j.parent,j.kind,j.mission,
        (SELECT r.role FROM board_roles r WHERE j.kind='role' AND r.project=j.project AND r.role=j.role COLLATE NOCASE) AS same,EXISTS(SELECT 1 FROM current_managers c JOIN chain ON c.role=chain.role
        WHERE c.project=j.project AND c.hiring=1 AND c.actor=? AND c.session_id=?) AS authorized
      FROM staffing_jobs j WHERE j.project=? AND j.id=?`,
    params:[...scope,who?.actor ?? null,who?.session ?? null,project,job],
  },{
    sql:`${chain} UPDATE staffing_jobs SET state=?,decision=?,reviewer=?,
      mission=CASE WHEN kind='role' AND parent IS NULL THEN coalesce(?,mission) ELSE mission END WHERE project=? AND id=? AND state='pending'
      AND (? OR EXISTS(SELECT 1 FROM current_managers c JOIN chain ON c.role=chain.role
        WHERE c.project=staffing_jobs.project AND c.hiring=1 AND c.actor=? AND c.session_id=?))
      AND (? OR kind='opening' OR parent IS NOT NULL OR (NOT EXISTS(SELECT 1 FROM board_roles WHERE project=?)
        AND length(trim(coalesce(?,mission,'')))>0))
      AND (? OR kind='opening' OR NOT EXISTS(SELECT 1 FROM board_roles r WHERE r.project=staffing_jobs.project AND r.role=staffing_jobs.role COLLATE NOCASE))
      RETURNING state,role`,
    params:[...scope,approve?'open':'rejected',token,who?.actor ?? 'human',chosen,project,job,Number(!who),
      who?.actor ?? null,who?.session ?? null,Number(!approve),project,chosen,Number(!approve)],
  },{
    sql:`INSERT INTO board_roles(project,role,parent,mission,purpose)
      SELECT project,role,parent,mission,purpose FROM staffing_jobs WHERE decision=? AND state='open' AND kind='role'`,
    params:[token],
  }]);
  const proposal=seen.rows[0];
  if (!result.rows.length && approve && !who && proposal?.state==='pending' && proposal.kind==='role' && proposal.parent===null && !chosen && !String(proposal.mission??'').trim())
    throw new PolylinedbError('invalid_input','最上位のミッションを入力してください。',400);
  if (!result.rows.length) throw refused(proposal,who,job);
  return result.rows[0];
}

function refused(seen: Record<string,unknown> | undefined, who: Principal | null, job: number) {
  const reason = !seen ? `Job ${job} is not in this project. Refresh pd_run for current proposals.`
    : seen.state !== 'pending' ? `Job ${job} is already ${seen.state}. Refresh pd_run for current proposals.`
    : who && !seen.authorized ? `Job ${job} for role ${seen.role} is outside your hiring authority. Only the session that joined as leader with delegated hiring for the role or a role above it, or a person on /ui/board, can decide.`
    : seen.same ? `The department ${seen.same} already has this name. Names that differ only in case count as the same. Reject this job.`
    : 'The project already has a root role. Reject this job, then propose the role again with a parent.';
  return new PolylinedbError('staffing_conflict',reason,409);
}

export async function grantHiring(db: DB, project: string, role: string, joined: number, grant: boolean) {
  const [result] = await db.batch([grant ? {
    sql:`INSERT INTO hiring_grants(project,role,joined)
      SELECT project,role,joined FROM current_managers WHERE project=? AND role=? AND joined=?
      ON CONFLICT(project,role) DO UPDATE SET joined=excluded.joined RETURNING role`,
    params:[project,role,joined],
  } : {
    sql:'DELETE FROM hiring_grants WHERE project=? AND role=? AND joined=? RETURNING role',params:[project,role,joined],
  }]);
  if (!result.rows.length) throw conflict();
}

// The audit row guards every write in the batch. Only a common strict ancestor can move resources.
export async function reorganize(db: DB, project: string, who: Principal, source: string, destination: string,
  reason: string, member?: string) {
  const token = crypto.randomUUID();
  const guard = 'EXISTS(SELECT 1 FROM team_moves WHERE token=?)';
  // Which roles the merge has to ask follows from the reviews and the hierarchy.
  // The stamp refuses the move when either changed after they were read.
  const stamp = `(SELECT count(*) FROM team_moves WHERE project=?)||':'||(SELECT count(*) FROM room_messages WHERE project=? AND topic GLOB 'mission-review:*')`;
  const [seen] = await db.batch([{sql:`SELECT ${stamp} AS stamp`,params:[project,project]}]);
  const ask = member ? null : askAfterMerge(await missionReviews(db,project),source,destination);
  const [result] = await db.batch([{
    sql:`WITH RECURSIVE tree(manager,role) AS (
        SELECT c.joined,r.role FROM board_roles r JOIN current_managers c ON c.project=r.project AND r.parent=c.role
        WHERE c.project=? AND c.actor=? AND c.session_id=?
        UNION SELECT tree.manager,r.role FROM board_roles r JOIN tree ON r.parent=tree.role WHERE r.project=?
      ), below(role) AS (
        SELECT ? UNION SELECT r.role FROM board_roles r JOIN below ON r.parent=below.role WHERE r.project=?
      )
      INSERT INTO team_moves(token,project,source,destination,member,reason,manager,moved)
      SELECT ?,?,?,?,?,?,a.id,? FROM agent_sessions s JOIN agent_tags a USING(project,name)
      WHERE s.project=? AND s.actor=? AND s.session_id=? AND EXISTS(SELECT 1 FROM tree x JOIN tree y USING(manager) WHERE x.role=? AND y.role=?) AND ? NOT IN below
      AND (? IS NULL OR EXISTS(SELECT 1 FROM board_members m JOIN agent_tags t ON t.id=m.agent
        WHERE m.project=? AND m.role=? AND t.name=?)) AND NOT EXISTS(
        SELECT 1 FROM board_members src JOIN board_members dst USING(project,agent)
        JOIN staffing_jobs j ON j.id=src.opening_id JOIN agent_tags t ON t.id=src.agent
        WHERE src.project=? AND src.role=? AND dst.role=? AND j.term='short'
          AND (? IS NULL OR t.name=?))
      AND ${stamp}=? RETURNING source,destination,member`,
    params:[project,who.actor,who.session,project,source,project,token,project,source,destination,member ?? null,
      reason,Date.now(),project,who.actor,who.session,source,destination,destination,member ?? null,project,source,member ?? null,
      project,source,destination,member ?? null,member ?? null,project,project,seen.rows[0].stamp as string],
  },{
    sql:`INSERT INTO board_members(project,role,agent,actor,session_id,opening_id)
      SELECT m.project,?,m.agent,m.actor,m.session_id,m.opening_id FROM board_members m JOIN agent_tags a ON a.id=m.agent
      WHERE m.project=? AND m.role=? AND (? IS NULL OR a.name=?) AND ${guard}
      ORDER BY m.joined ON CONFLICT DO NOTHING`,
    params:[destination,project,source,member ?? null,member ?? null,token],
  },{
    sql:`UPDATE board_roles SET selected=NULL WHERE project=? AND role=? AND
      (? IS NULL OR selected=(SELECT id FROM agent_tags WHERE project=? AND name=?)) AND ${guard}`,
    params:[project,source,member ?? null,project,member ?? null,token],
  },{
    sql:`DELETE FROM board_members WHERE project=? AND role=? AND
      (? IS NULL OR agent=(SELECT id FROM agent_tags WHERE project=? AND name=?)) AND ${guard}`,
    params:[project,source,member ?? null,project,member ?? null,token],
  },{
    sql:`UPDATE staffing_jobs SET state='filled' WHERE project=? AND role=? AND state='open'
      AND EXISTS(SELECT 1 FROM board_members WHERE project=? AND role=?) AND ${guard}`,
    params:[project,destination,project,destination,token],
  },...member ? [] : [
    {sql:`UPDATE board_roles SET parent=? WHERE project=? AND parent=? AND ${guard}`,params:[destination,project,source,token]},
    {sql:`UPDATE staffing_jobs SET state='retired' WHERE project=? AND (role=? OR parent=?) AND state IN ('pending','open') AND ${guard}`,
      params:[project,source,source,token]},
    {sql:`DELETE FROM board_roles WHERE project=? AND role=? AND ${guard}`,params:[project,source,token]},
    ...ask ? [askRoles(project,token,ask.record,ask.roles)] : [],
  ],...deliverReviews(project)]);
  if (!result.rows.length) throw conflict();
  return result.rows[0];
}
