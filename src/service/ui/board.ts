import { projectDirectory } from './project-picker.ts';
import { settingsReturn, sidePanel, type SidePanel } from './side-panel.ts';
import { capabilityList, memberConversation, memberRequests, memberStyles } from './member.ts';
import { visualBoard, agentDisplay, isPaused, agentFace, cardFaces, roster, departmentLinks } from './roster.ts';
import { missionParts, missionBlock, missionStyles } from './mission.ts';
import { missionReview, reviewStyles } from './mission-review.ts';
import { rosterStyles, panelScript, panelPolicy } from './panel.ts';
import { delegatedReviewer, unanswered } from './attention.ts';
import { addByOwner, departmentForm, openingForm, withdrawForm, hireStyles } from './hire.ts';
import { launchParts, launchPress, type BoardLauncher } from './launch.ts';
import { departmentPress, departmentSections, departmentStyles } from './department.ts';
import { departmentReports, reportStyles } from './reports.ts';
import { glossary, glossaryStyles } from './glossary.ts';
import { currentRole, launches, withdrawJob, missionReviews, reviewHistory, practiceRows, pullHistory, teamSummary, boardTerms, missionTerms, PolylinedbError, saveRootMission, grantHiring, decideJob, appoint, roomProject, setLanguage } from '../../records/index.ts';
import type { SqlExecutor } from '../../records/persistence/persistence.ts';
import { styles as sharedStyles } from './assets.ts';
import { compactTime, escape, projectHref, fullTime, pageHeadMetadata, pageHeader, title, zoneLabel } from './html.ts';
import { zoneSetting, saveZone } from './zone.ts';

const text = (v: unknown) => escape(String(v ?? ''));
const styles = `
.pulls{margin:16px 0;padding:14px;border:1px solid var(--hair);border-radius:10px}.pulls h2{margin:0}.pulls>small{width:100%}.pulls summary{color:var(--you)}
:root{color-scheme:light}
main{overflow-wrap:anywhere}
main header,section,main form,.board-row{display:flex;align-items:center;gap:12px;flex-wrap:wrap}
main header,.board-row{justify-content:space-between}main header{border-bottom:1px solid var(--hair);padding-bottom:12px}
main a,strong{color:var(--you)}main a{text-underline-offset:3px}main a:hover{text-decoration-thickness:2px}h1{font-size:18px;margin:14px 0 6px}
h2{font-size:18px;margin:26px 0 12px}h3,p{margin:4px 0}small,summary,section{color:var(--ink2)}summary{cursor:pointer}
main form{max-width:100%}main select{width:auto;max-width:100%}
main input[name=language],main input[name=timezone],button{min-height:44px;max-width:100%;border:1px solid var(--edge);border-radius:var(--r2);padding:7px 12px;background:var(--surface);color:inherit;font:inherit}
button{cursor:pointer;background:var(--you);border-color:transparent;color:var(--on);font-weight:700}button:hover{background:var(--ink)}
article,.history{background:var(--surface);border:1px solid var(--hair);border-radius:var(--r);padding:18px;margin:0 0 12px}
.person>svg{vertical-align:middle;margin-right:6px}
.person{padding:10px 0;border-top:1px solid var(--hair)}
.detail .person p{margin:3px 0}.detail .person b+small{display:inline;margin:0}
.person .question{padding:6px 10px;margin-top:6px}
.work-link{display:block;margin-top:4px}.work-link:focus-visible{outline-offset:0}
.overview{display:flex;gap:16px;flex-wrap:wrap;margin:8px 0}
.reply-load{margin:10px 0;background:var(--surface);padding:4px 12px;border-radius:var(--r2);overflow-wrap:anywhere}
.reply-load summary span{display:inline-flex;margin-inline-end:6px;align-items:center;max-width:100%;vertical-align:middle}.reply-load svg{flex:none;vertical-align:middle;margin-right:4px}.reply-load summary{padding:9px 0;font-weight:600}.reply-load table{border-collapse:collapse;width:100%;font-size:14px}
.reply-load th,.reply-load td{padding:7px 2px;text-align:right;border-bottom:1px solid var(--hair)}
.reply-load th:first-child{text-align:left;width:38%}.reply-load small{display:block;padding:6px 0}
.waits summary{padding:9px 0;font-weight:600;color:var(--ink)}
.waits{display:block;margin:14px 0;color:var(--ink2);font-size:14px}
.waits h2{font-size:15px;margin:0 0 5px;color:var(--ink)}
.waits ul{list-style:none;padding:0;margin:0}.waits li{padding:7px 0;border-bottom:1px solid var(--hair)}
.waits b{color:var(--ink)}.waits strong{font-size:13px}
.signal{display:block;font-size:14px;font-weight:700;color:var(--stuck);margin-top:5px}
.signal.owner{color:var(--you)}
.event{border-top:1px solid var(--hair);padding-top:10px;margin-top:10px}.event p{white-space:pre-wrap}
.question{border-radius:10px;box-shadow:inset 0 -2px var(--stuck);background:var(--stuck-wash);padding:10px 14px;margin-top:14px}
em{font-style:normal;color:var(--stuck)}.reply{white-space:pre-wrap;padding:12px 0;border-bottom:1px solid var(--hair)}
.org{overflow:auto;overflow-anchor:none;--joint:30px;padding:6px 6px 18px;margin-bottom:18px;--line:var(--edge);--gap:21px}
.org ul{display:flex;flex-direction:column;justify-content:flex-start;list-style:none;padding:0;margin:0}
.org li{position:relative;display:flex;align-items:flex-start;width:max-content;padding:0 0 12px}
.org ul ul{padding-left:calc(2 * var(--gap));position:relative}
.org ul ul:before,.org li li:before,.org li li:after{content:"";position:absolute;left:0;top:var(--joint);width:var(--gap);border-top:1px solid var(--line)}
.org li li:before{left:calc(-1 * var(--gap))}
.org li li:after{left:calc(-1 * var(--gap));width:0;top:0;bottom:0;border:0;border-left:1px solid var(--line)}
.org li li:first-child:after{top:var(--joint)}.org li li:last-child:after{bottom:calc(100% - var(--joint))}
.org details{margin:0}
.node{width:clamp(270px,calc(30vw - 36px),330px);border:1px solid var(--hair);border-radius:var(--r2);background:var(--surface)}
.org .node.proposed{border:2px dotted var(--agents);background:var(--agents-wash)}
.org .node.paused{background:var(--bg);border-style:dashed}
.org .node.paused .badge{background:var(--surface);color:var(--ink);border:1px solid var(--edge)}
.pause-note{display:block;margin-top:5px;font-size:13px;line-height:1.5;color:var(--ink2);overflow-wrap:anywhere}.pause-note small{display:block}
.org .node.vacant{border:2px dashed var(--edge);background:transparent}
.node.vacant .badge{background:var(--surface);color:var(--ink2);border:1px dashed var(--edge)}
.node{display:block;padding:12px 14px;text-decoration:none;color:var(--ink)}
.node:hover,.node:focus-visible,.org li:target>.dept>.node{border-color:var(--you);box-shadow:0 0 0 2px var(--you-wash)}
.node b{font-size:16px;flex:1 1 auto;max-width:100%;line-height:1.35;overflow-wrap:break-word}
.node .board-row{gap:6px}
.faces{display:flex;flex-wrap:wrap;gap:5px;margin-top:6px}
.faces svg{display:block}
.faces .roster-count{font-size:12px}.faces .roster-count b{font-size:inherit}
.face-chip .leads{color:var(--you);font-size:12px;line-height:1}
.resting-people{margin-top:14px;padding:4px 14px 12px;border-radius:10px;background:var(--hair)}
textarea[name=rootMission]{display:block;box-sizing:border-box;width:100%;font:inherit;resize:vertical;margin:8px 0}
.node{position:relative;anchor-name:--node;anchor-scope:--node}
.node:hover,.node:focus-visible{z-index:3}
.preview,.face-name{display:none;position:absolute;z-index:4;left:0;top:100%;width:100%;padding:10px 12px;background:var(--surface);border:1px solid var(--edge);border-radius:10px;box-shadow:0 6px 18px #11182724;color:var(--ink);font-size:13px;line-height:1.55;overflow-wrap:anywhere}
.preview{pointer-events:none;top:0;left:calc(100% + 8px);width:min(290px,94vw);max-height:min(150px,96dvh);overflow:hidden}
.preview>span{display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.preview>.focus:first-child{white-space:normal;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;font-weight:600}
.face-chip{display:inline-flex;position:relative;align-items:center;min-width:0;max-width:100%;anchor-name:--face;anchor-scope:--face}
.face-chip svg{pointer-events:none;flex:none}
.face-name{z-index:5;top:auto;bottom:100%;width:max-content;max-width:min(230px,85vw);padding:4px 8px;pointer-events:none}
@supports (anchor-scope:--node) and (top:anchor(bottom)){
.preview,.face-name{position:fixed;position-try-fallbacks:flip-block}
.preview{position-anchor:--node;left:calc(anchor(right) + 8px);top:clamp(2dvh,anchor(top),max(2dvh,98dvh - 150px));position-try-fallbacks:flip-inline,--preview-below,--preview-above}
@position-try --preview-below{left:clamp(3vw,anchor(left),calc(97vw - min(290px,94vw)));top:calc(anchor(bottom) + 6px)}
@position-try --preview-above{left:clamp(3vw,anchor(left),calc(97vw - min(290px,94vw)));top:auto;bottom:calc(anchor(top) + 6px)}
.face-name{position-anchor:--face;bottom:anchor(top);left:clamp(3vw,anchor(left),calc(97vw - min(230px,85vw)))}
}
.node:focus-visible .preview{display:block}
@media(hover:hover){
@keyframes show-preview{from{visibility:hidden}to{visibility:visible}}
.node:hover:not(:focus-visible) .preview{display:block;animation:show-preview 0s 300ms backwards}
.face-chip:hover .face-name{display:block}
}
@media(hover:none){
.face-chip{gap:4px}
.face-name{display:inline;position:static;background:none;border:0;box-shadow:none;padding:0;max-width:100%;min-width:0;font-size:12px}
}
.focus{display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.working{color:var(--you);font-weight:700}
.task{display:flex;gap:6px;align-items:center;margin-top:5px;font-size:14px}.task svg{flex:none}
.task .name{max-width:40%;flex-shrink:0;color:var(--ink);font-weight:600}
.node .badge{color:var(--ink2);background:var(--bg)}
.org li:last-child{padding-bottom:0}
.detail{padding:4px 16px 16px;border-top:1px solid var(--hair);font-size:14px}
.detail p{margin:10px 0}.detail small{display:block;margin-top:8px}
.handoff{border-top:1px solid var(--hair);padding-top:10px}
.handoff textarea{display:block;width:100%;margin-top:6px;resize:vertical;font:inherit;user-select:all}
@media(min-width:971px) and (max-height:800px){
main{padding-top:10px}main header{padding-bottom:6px}
.node{padding-block:9px}
}
@media(max-width:970px){
.org li{display:block;width:100%;padding:0 0 10px}.org ul ul{padding:10px 0 0 19px}
.org ul ul:before{display:none}.org li li:before{top:42px;left:-11px;width:11px}
.org li li:after,.org li li:first-child:after{left:-11px;top:-10px}.org li li:last-child:after{bottom:calc(100% - 42px)}
.node{width:100%}.node{padding:11px}.node b{font-size:15px}
}
.badge{background:var(--land-wash);color:var(--land);border-radius:5px;padding:3px 8px;font-size:13px}
.badge.outlook{background:var(--bg);color:var(--ink)}.badge.outlook.older{color:var(--ink2);filter:grayscale(75%)}

.pre{white-space:pre-wrap}details{margin-top:10px}main form{margin:6px 0}section{margin:8px 0 14px}section b{color:var(--ink)}

`;

// An older mission is one paragraph and keeps its look.
const lead = (r: Record<string,unknown>) => text(missionParts(r.mission).lead || 'ミッション未設定');
const brief = (r: Record<string,unknown>) => (missionParts(r.mission).details.length ? missionBlock(r.mission) : r.mission ? `<p class="pre"><strong>Mission</strong>　${text(r.mission)}</p>` : '');

// Room membership follows the stable key, while shared notes use the current project name.
async function roleHandoffs(db: SqlExecutor, project: string, current: string) {
  const [notes,schema] = await db.batch([{
    sql:`SELECT r.role,count(*) AS matches,max(m.updated_at) AS updated_at
      FROM board_roles r JOIN memories m ON m.project=? AND m.title='Role handoff: ' || r.role
      WHERE r.project=? GROUP BY r.role`,params:[current,project],
  },{
    sql:"SELECT 1 FROM sqlite_schema WHERE type='table' AND name='agent_reliefs'",params:[],
  }]);
  const paused = schema.rows.length ? (await db.batch([{
    sql:`SELECT r.role,a.name,s.name AS successor,t.reason,r.return_at
      FROM agent_reliefs r JOIN retired_agents t ON t.token=r.accepted_token AND t.agent=r.member
      JOIN agent_tags a ON a.id=r.member JOIN agent_tags s ON s.id=r.successor
      WHERE r.project=? ORDER BY r.offered_at DESC`,params:[project],
  }]))[0].rows : [];
  return (role: unknown, lastOperation: number, boardTime: (value: unknown) => string) => {
    const note = notes.rows.find(n=>n.role===role);
    const updated = Date.parse(String(note?.updated_at));
    const status = !note ? 'メモなし' : Number(note.matches)>1 ? 'メモが複数あります。内容を確認してください。'
      : 'メモあり · 更新 '+(Number.isFinite(updated) ? boardTime(updated) : '日時不明');
    const hint = note?.matches===1 && lastOperation>updated
      ? `<small>参考 · 作業報告がある担当者の最終活動（${boardTime(lastOperation)}）より古いメモです。活動時刻は報告時刻と異なる場合があります。</small>` : '';
    const line = `/pd-run project=${JSON.stringify(current)} role=${JSON.stringify(role)} agent=後任の名前 自分専用の新しいセッションで開始し、ミッションと許可範囲を確認してください。goal には、休止・退任・交代の完了を終わりの条件として入れてください。前の担当は、pd_run が休止を返したら goal を完了して止まってください。`;
    const absences = paused.filter(r=>r.role===role).map(r=>
      `<p><b>休止中 · ${text(r.name)}</b>（後任 ${text(r.successor)}）<br>${text(r.reason)}<br>復帰予定 · ${r.return_at == null || !Number.isFinite(new Date(Number(r.return_at)).getTime()) ? '未定' : boardTime(r.return_at)}</p>`).join('');
    return `<div class="handoff">${absences}<strong>Handover</strong> · ${status}${hint}
      <details><summary>Start text for a successor</summary><label>コピーして「後任の名前」を置き換えてください。
      <textarea readonly rows="7">${text(line)}</textarea></label></details></div>`;
  };
}

export async function serveBoard(request: Request, db: SqlExecutor, manage: boolean, launcher?: BoardLauncher) {
  const url = new URL(request.url);
  const projects = await projectDirectory(db);
  const name = url.searchParams.get('project') ?? projects.find(p=>p.team)?.name ?? projects[0]?.name;
  const room = name === undefined ? undefined : await roomProject(db,name);
  const project = room?.key;
  const current = room?.current;
  if (current !== undefined && !projects.some(p=>p.name===current)) return new Response('Unknown project',{status:404});
  const action = '/ui/board?project='+encodeURIComponent(current ?? '');
  const side = async (known: Pick<Parameters<typeof sidePanel>[1],'board'|'setting'> = {}) => room
    ? sidePanel(db,{...known,projects,project:room,tab:'board',manage,url,links:board=>manage ? departmentLinks(board,room.current) : ''}) : undefined;
  if (current && !projects.some(p=>p.name===current && p.team)) {
    if (request.method!=='GET') return new Response(null,{status:405});
    return boardResponse(current,manage,'Organization',`<h1>${text(current)}</h1><p>チームはまだありません。</p>
      <a href="${text(projectHref(null,current))}">チケットを見る →</a>`,'',await side());
  }
  if (request.method === 'POST') {
    if (!manage || !project || request.headers.get('origin') !== url.origin) return new Response(null,{status:403});
    if (!request.headers.get('content-type')?.startsWith('application/x-www-form-urlencoded')) return new Response(null,{status:415});
    const form = new URLSearchParams(await request.text());
    let location = action;
    if (form.has('add')) {
      const made = await addByOwner(db,project,form);
      if ('reason' in made) {
        const opening = form.get('add')==='opening', role = form.get('role') ?? '';
        const shown = await visualBoard(db,project);
        return boardResponse(current,manage,opening ? 'メンバーを募集' : '部署を追加',`<header><a href="${action}">← Organization</a></header>
          <h1>${opening ? text(role)+' のメンバーを募集' : '部署を追加'}</h1><article>${opening ? openingForm(action,role,'',form,made.reason) : departmentForm(action,shown.roles,form,made.reason)}</article>`,'',
          await side({board:shown}),'',true,made.status);
      }
      location += '&dept='+encodeURIComponent(made.role)+'#job-'+made.id;
    } else if (['target','raise','assign','unassign'].some(field=>form.has(field))) {
      const role = form.get('role');
      try { await departmentPress(db,project,current!,form); }
      catch (error) {
        if (!(error instanceof PolylinedbError) || error.status >= 500) throw error;
        return boardResponse(current,manage,'Organization',`<header><a href="${action}${role ? '&amp;dept='+encodeURIComponent(role) : ''}">← ${role ? text(role) : 'Organization'}</a></header><article><p role="alert"><strong>${text(error.message)}</strong></p></article>`,'',await side(),'',true,error.status);
      }
      if (form.has('target') && !role) location = '/ui/today?project='+encodeURIComponent(current!);
      else location += '&dept='+encodeURIComponent(role ?? '')+(form.has('target') ? '' : '#issues');
    } else if (form.has('launch')) {
      if (!launcher || !current) return new Response(null,{status:403});
      location = await launchPress(db,project,current,launcher,form);
    } else if (form.has('withdraw')) {
      let gone;
      try { gone = await withdrawJob(db,project,Number(form.get('withdraw'))); }
      catch (error) {
        if (!(error instanceof PolylinedbError) || error.status >= 500) throw error;
        return boardResponse(current,manage,'Openings',`<header><a href="${action}">← Organization</a></header><article><p role="alert"><strong>${text(error.message)}</strong></p></article>`,'',await side(),'',true,error.status);
      }
      if (form.has('role') && gone.kind==='opening') location += '&dept='+encodeURIComponent(gone.role)+'#hire';
    } else if (form.has('job') && ['approve','reject'].includes(form.get('decision') ?? '')) {
      await decideJob(db,project,null,Number(form.get('job')),form.get('decision')==='approve',form.get('rootMission')??undefined);
      if (form.has('role')) location += '&dept='+encodeURIComponent(form.get('role')!)+'#hire';
    } else if (form.has('rootMission') && form.has('previous')) {
      const role=form.get('role')??'';
      await saveRootMission(db,project,role,form.get('previous')!.replace(/\r\n?/g,'\n'),form.get('rootMission')!);
      location+='&dept='+encodeURIComponent(role);
    } else if (form.has('hiring')) {
      await grantHiring(db,project,form.get('role') ?? '',Number(form.get('joined')),form.get('hiring')==='grant');
    } else if (form.has('timezone') || form.has('language')) {
      if (form.has('timezone')) await saveZone(db,project,form.get('timezone')!);
      else await setLanguage(db,project,form.get('language')!);
      location = settingsReturn(form.get('back'),url.origin,action);
    } else await appoint(db,project,null,form.get('role') ?? '',form.get('member') ?? '');
    return new Response(null,{status:303,headers:{location,'cache-control':'no-store'}});
  }
  if (request.method !== 'GET') return new Response(null,{status:405});
  if (url.searchParams.has('capabilities')) {
    if (!manage) return new Response(null,{status:403});
    if (!current || !project) return new Response('Unknown project',{status:404});
    const [content,board] = await Promise.all([capabilityList(db,project,current),visualBoard(db,project)]);
    return boardResponse(current,manage,'Start and wake · '+current,
      `<header><a href="${action}">← Organization</a><b>${text(current)}</b></header>${content}`,
      '.capabilities{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,320px),1fr));gap:12px;margin-top:16px}.capabilities article{margin:0}',await side({board}),roster(board,current));
  }
  if (current && url.searchParams.has('q')) {
    const query = (url.searchParams.get('q') ?? '').trim();
    const page = Number(url.searchParams.get('page') ?? 0);
    if (query.length > 256 || !Number.isSafeInteger(page) || page<0 || page>1_000_000) return new Response('Invalid search',{status:400});
    const {terms,more} = await boardTerms(db,current,query,page);
    const link = (target: number, label: string) =>
      `<a href="${action}&amp;q=${encodeURIComponent(query)}&amp;page=${target}#glossary">${label}</a>`;
    return boardResponse(current,manage,'Glossary · '+current, `
      <header><a href="${action}">← Organization</a><b>${text(current)}</b></header>
      ${glossary(terms,current,query)}
      <nav class="board-row">${page ? link(page-1,'← 前の30件') : ''}${more ? link(page+1,'次の30件 →') : ''}</nav>`, glossaryStyles,await side(),'',false);
  }
  // Claims use the public issue project. Sessions keep the stable room key
  // across renames. A display label alone does not identify a session.
  const memberName = manage ? url.searchParams.get('agent') : null;
  if (memberName !== null && url.searchParams.has('dept')) return new Response('Choose one member or department',{status:400});
  const [board,practices,vocabulary,standing,requests,handoff,work,setting,started] = await Promise.all([
    project ? visualBoard(db,project) : null,
    project ? practiceRows(db,project) : [],
    current ? missionTerms(db,current) : [],
    current ? teamSummary(db,current) : null,
    manage && project && !url.searchParams.has('records') && !url.searchParams.has('dept') ? unanswered(db,project,memberName) : [],
    manage && project && current && memberName===null ? roleHandoffs(db,project,current) : null,
    current ? db.batch([{
      sql: `SELECT i.id,substr(i.body,1,160) AS body,s.name,c.agent_label
        FROM issues i JOIN issue_claims c ON c.issue_id=i.id
        JOIN memory_store_identity d ON d.singleton=1 AND d.incarnation=c.incarnation
        LEFT JOIN agent_sessions s ON s.project=? AND s.actor=c.actor AND s.session_id=c.session_id
        WHERE i.project=? AND c.released_at IS NULL AND c.expires_at>unixepoch()
        AND (? IS NULL OR s.name=?) ORDER BY c.expires_at,i.sort_key LIMIT 51`,
      params:[project!,current,memberName,memberName],
    }]) : [],
    zoneSetting(db,current),
    launcher && project ? launches(db,project) : null,
  ]);
  const { zone } = setting;
  const launch = launchParts(started,!launcher ? 'hidden' : current && launcher.send(current) ? 'ready' : 'unset',action,value=>boardTime(value));
  const boardTime = (value: unknown) => compactTime(Number(value)/1000,zone);
  const reviewed = project ? url.searchParams.get('dept') : null;
  const [reviews,reviewLog] = reviewed !== null ? await Promise.all([missionReviews(db,project!),reviewHistory(db,project!,reviewed)]) : [[],[]];
  const { agents, roles, members, comments, jobs, history } = board ?? {history:[],jobs:[],agents:[],roles:[],members:[],comments:[]};
  const draft=manage && current && (roles.some(r=>r.parent===null && !r.mission && r.role===url.searchParams.get('dept')) ||
    jobs.some(j=>j.kind==='role' && j.parent===null && j.state==='pending'))
    ? (await db.batch([{sql:"SELECT substr(body,1,1000) AS draft FROM memories WHERE project=? AND title IN ('Project mission draft','Project charter') ORDER BY title='Project mission draft' DESC,updated_at DESC,id LIMIT 1",params:[current]}]))[0].rows[0]?.draft : '';
  const missionField=(value:unknown)=>`<label>プロジェクトのゴール（ミッション）
    <small>1行目は短い一文にします。2行目からは詳細を1行に1つずつ、- で始めて書きます。内容を確認してから保存してください。未設定の場合は共有メモの案または憲章を表示します。</small>
    <textarea name="rootMission" rows="10" maxlength="1000" required>${text(value)}</textarea></label>`;
  // The records list every job. A department shows its own, and its forms lead back to it.
  const jobCard = (job: typeof jobs[number], home?: string) => `<article id="job-${text(job.id)}">
    <div class="board-row"><b>${text(job.role)} · ${job.kind==='role'?'新設 · 長期':'増員 · '+(job.term==='short'?'短期':job.term==='long'?'長期':'未設定')}</b>
    <span class="badge">${job.state==='open'?'募集中':'承認待ち'}</span></div>
    <small>提案者 ${text(job.proposer ?? 'オーナー')} · 優先度 ${text(job.priority)} · ${text(job.parent ?? '最上位')}</small>
    ${job.kind==='opening' ? `<p class="pre">${text(job.purpose)}</p>` : brief(job) || '<p><em>ミッション未設定</em></p>'}
    ${manage && job.state==='pending' ? `<form method="post" action="${action}">
      <input type="hidden" name="job" value="${text(job.id)}">${home===undefined ? '' : `<input type="hidden" name="role" value="${text(home)}">`}
      ${job.kind==='role' && job.parent===null ? missionField(job.mission || draft) : ''}
      <button name="decision" value="approve">募集を開始</button>
      <button name="decision" value="reject" formnovalidate>見送る</button></form>` : ''}
    ${manage && (job.state==='open' || job.parent!==null) ? launch.opening(job,home) : ''}${manage && job.state==='open' ? withdrawForm(action,job,home) : ''}</article>`;
  const openings = jobs.map(job => jobCard(job)).join('');
  const cutoff = Date.now() - 15 * 60_000;
  const recent = new Set(agents.filter(a => Number(a.last_check) >= cutoff).map(a => a.name));
  const consulting = (a: typeof agents[number]) => recent.has(a.name) && !!a.blocker;
  const working = (a: typeof agents[number]) => agentDisplay(a, cutoff).state === 'working';
  const claims = (work[0]?.rows ?? []).slice(0,50);
  const assigned = new Set(members.map(m=>m.name));
  const issue = (row: Record<string,unknown>) =>
    `<a class="work-link" href="/ui/i/${encodeURIComponent(String(row.id))}">${text(title(String(row.body))) || "担当チケット"}</a>`;
  const roleLinks = standing?.roles.map(row => {
    const path = current!.split('/').map(encodeURIComponent).join('/');
    return `<li><a href="/ui/role/${path}/${encodeURIComponent(row.slug)}">${text(row.title)}</a> · ${text(row.holder?.agent_label ?? (row.holder ? '担当あり' : '担当なし'))} · 作業中 ${row.owned.in_progress}件${row.holder?.report ? '<p>'+text(row.holder.report.text)+'</p>' : ''}</li>`;
  }).join('');
  const who = (name: unknown) => {
    const departments = members.filter(m=>m.name===name).map(m=>text(m.role)).join('・');
    return (departments || '部署未設定')+' / '+text(name);
  };
  const waits = [];
  const short = (value: string) => {
    const chars = Array.from(value);
    return text(chars.length > 40 ? chars.slice(0,40).join('')+'…' : value);
  };
  const requestInfo = (a: typeof agents[number]) => a.request_since == null ? '' :
    ' · 未完了 '+Number(a.request_count)+'件 · 最古の依頼または期限 '+boardTime(a.request_since);
  const target = (reason: string) => {
    const parts = /^(?:部署内[：:]\s*)?([^：:]+)[：:]\s*(.+)$/u.exec(reason);
    const name = parts?.[1].trim();
    return name && (agents.some(a=>a.name===name) || roles.some(r=>r.role===name)) ?
      {label:name+' に確認中',question:parts![2]} :
      {label:/^部署内[：:]/u.test(reason)?'部署内で回答待ち':'ブロック中',question:reason.replace(/^部署内[：:]/u,'')};
  };
  // A question to the owner stands in the side panel, not in the page.
  for (const a of agents.filter(a=>consulting(a) && !/^オーナー確認[：:]/u.test(String(a.blocker)))) {
    const {label,question} = target(String(a.blocker));
    waits.push(`<li><details><summary><b>${who(a.name)}</b> · ${text(label)} · ${short(question)}</summary><p>${text(question)}</p></details></li>`);
  }
  const waiting = waits.length ? '<details class="waits"><summary>Waiting between agents · '+waits.length+'</summary><ul>'+waits.join('')+'</ul></details>' : '';
  function replySummary() {
    if (!requests.length) return '';
    const totals = new Map<string,{incoming:number;outgoing:number;received:number;sent:number}>();
    for (const row of requests) {
      const writer=String(row.writer), recipient=String(row.recipient);
      for (const name of new Set([writer,recipient])) {
        if (memberName!==null && name===memberName) continue;
        const entry=totals.get(name) ?? {incoming:0,outgoing:0,received:Infinity,sent:Infinity};
        if (name===recipient) entry.incoming+=Number(row.total);
        if (name===writer) entry.outgoing+=Number(row.total);
        if (name===recipient) entry.received=Math.min(entry.received,Number(row.oldest));
        if (name===writer) entry.sent=Math.min(entry.sent,Number(row.oldest));
        totals.set(name,entry);
      }
    }
    const rows=[...totals].sort(([a,x],[b,y])=>y.incoming-x.incoming || y.outgoing-x.outgoing || a.localeCompare(b));
    if (!rows.length) return '';
    const [name,top]=rows[0];
    const [sender,most]=rows.reduce((best,row)=>row[1].outgoing>best[1].outgoing?row:best);
    const age=(stamp:number)=>{
      if (!Number.isFinite(stamp)) return '—';
      const minutes=Math.max(0,Math.floor((Date.now()-stamp)/60000));
      return minutes<60?minutes+'分':Math.floor(minutes/60)+'時間';
    };
    const people = new Map(agents.map(a=>[String(a.name),a]));
    const identity = (name:string) => {
      const agent = people.get(name);
      return (agent ? agentFace(name,agentDisplay(agent,cutoff),16,board?.looks.get(name)) : '')+text(name);
    };
    const summary=memberName===null
      ? '返信待ち · <span>'+identity(name)+' が未回答の依頼 '+top.incoming+'件</span> <span>'+identity(sender)+' が返信待ち '+most.outgoing+'件</span>'
      : '返信待ちの内訳 · 相手別';
    return `<details class="reply-load"><summary>${summary}</summary>
      <table><thead><tr><th>${memberName===null?'担当者':'相手'}</th><th>未回答の依頼<br>件数・最長</th><th>返信待ち<br>件数・最長</th></tr></thead>
      <tbody>${rows.map(([agent,entry])=>{

        return `<tr><th><a href="${action}&amp;agent=${encodeURIComponent(agent)}">${identity(agent)}</a></th>
          <td>${memberName===null?entry.incoming:entry.outgoing} <small>${age(memberName===null?entry.received:entry.sent)}</small></td>
          <td>${memberName===null?entry.outgoing:entry.incoming} <small>${age(memberName===null?entry.sent:entry.received)}</small></td></tr>`;
      }).join('')}</tbody></table>
      <small>${memberName===null?'各担当者':'本人'}が未回答の依頼と、返信を待っている依頼。公開の未着手・未返信分を宛先ごとに1件と数えます。</small></details>`;
  }
  const selected = agents.find(a=>a.name===memberName);
  if (memberName !== null && !selected) return new Response('Unknown member',{status:404});
  const panel = await side({board:board ?? undefined,setting});
  const strip = manage && board && current ? roster(board,current,selected ? String(selected.name) : undefined, cutoff) : '';
  // The label already says 休止中, so the prefix is not repeated beside it.
  const wake = (a: typeof agents[number]) => {
    const [own,record,before] = String(a.standby).split('\n');
    const [name,at] = record?.split(' ') ?? [];
    return text(own.replace(/^休止中[：:]\s*/u,''))+(name ? '（'+text(name)+' が '+boardTime(Date.parse(at))+' に記録）' : '')+(before ? '<br>その前の状態 · '+text(before) : '');
  };
  // The reason, the decision maker and the restart condition are the words of
  // the member, or of the leader who recorded the pause. The last operation is the closest saved time to the pause.
  const pauseNote = (a: typeof agents[number]) =>
    wake(a)+'<small>最終活動 '+boardTime(a.last_check)+'</small>';
  function person(a: typeof agents[number],leader?: unknown,full = !manage) {
    const display = agentDisplay(a, cutoff);
    const face = agentFace(String(a.name), display, 24,board?.looks.get(String(a.name)));
    const standby = a.standby ? `<p>${display.label}${requestInfo(a)} · ${wake(a)} · 最終活動 ${boardTime(a.last_check)}</p>` : '';
    if (!full) return `<div class="person">${face}<b>${text(a.name)}</b>${a.name===leader?' <span class="badge">リーダー</span>':''}
      <a href="${action}&amp;agent=${encodeURIComponent(String(a.name))}">詳細</a>
      ${standby}${working(a) ? '<p>'+text(a.task)+'</p>' : ''}
      ${claims.filter(c=>c.name===a.name).map(issue).join('')}</div>`;
    const profile = manage && memberName===null ? `<a href="${action}&amp;agent=${encodeURIComponent(String(a.name))}">詳細</a>` : "";
    const replies = comments.filter(c=>c.topic===a.topic).reverse();
    const seen = a.last_check ? boardTime(a.last_check) : '未確認';
    return `<div class="person">${face}<b>${text(a.name)}</b>${a.name===leader?' <span class="badge">リーダー</span>':''} <small>${text(a.kind)}</small> ${profile}
      <p><strong>${working(a) ? '作業中' : a.task ? '直近の報告' : '目標'}</strong>　${text(a.task || a.goal || '未共有')}</p>
      ${claims.filter(c=>c.name===a.name).map(issue).join('')}
      ${a.blocker ? `<div class="question"><em>${consulting(a) ? text(display.label==='オーナー確認待ち' ? display.label : target(String(a.blocker)).label) : '直近の相談'}</em><p>${text(a.blocker)}</p>
        ${replies.map(c=>'<div class="reply"><strong>'+text(c.writer)+'</strong>　'+text(c.body)+'</div>').join('')}</div>` : ''}
      <small>${a.standby ? display.label+requestInfo(a)+" · "+wake(a)+" · " : ""}${a.status ? text(a.status)+" · " : ""}最終活動 ${seen}</small>
      ${manage ? takeover(a,leader!==undefined && a.name===leader) : ''}</div>`;
  }
  // The person sees what moves before the one confirmation.
  function takeover(a: typeof agents[number],leads: boolean) {
    const held = members.filter(m=>m.name===a.name);
    return held.length===1 ? launch.takeover({member:String(a.name),kind:String(a.kind),role:String(held[0].role),leads,active:recent.has(a.name),
      task:String(a.task ?? ''),claims:claims.filter(c=>c.name===a.name).map(issue).join('')}) : '';
  }
  const department = url.searchParams.get('dept');
  const opened = department === null ? undefined : roles.find(r=>r.role===department);
  const below = (parent: unknown): string[] => roles.filter(r=>r.parent===parent).flatMap(r=>[String(r.role),...below(r.role)]);
  const [sections,reported] = opened && project && current ? await Promise.all([
    departmentSections(db,{project,current,role:department!,manage,action,zone,board:manage ? board : null,...(opened.parent===null ? {order:below(null)} : {})}),
    departmentReports(db,project,department!,zone,opened.evidence),
  ]) : ['',null];
  function pausedRole(role: unknown) {
    const names = new Set(members.filter(m=>m.role===role).map(m=>m.name));
    const people = agents.filter(a=>names.has(a.name));
    return people.length>0 && people.every(isPaused);
  }
  const rank = (r:Record<string,unknown>) => r.signal==='red'?0:r.signal==='yellow'?1:2;
  // A decision someone asked for stays open while the role is paused.
  const settled = (r:Record<string,unknown>) => pausedRole(r.role) && r.signal!=='red';
  function signalLabel(r:Record<string,unknown>,detail=false) {
    const estimate = detail && reported ? reported.progress+reported.earlier : '';
    if (!r.signal) return '<span class="badge outlook">未報告</span>'+estimate;
    const at = Number(r.reported);
    const stale = Date.now()-at>86400000;
    const label = r.signal==='red'?'🔴 要判断':r.signal==='yellow'?'🟡 注意':'🟢 順調';
    const stamp = text(fullTime(at/1000,zone));
    const tag = `<span class="badge outlook${stale?" older":""}">${stale?'前回 · ':''}${label}</span>`;
    if (!detail) return tag+(stale?'<small>'+stamp+'</small>':'');
    return `<section><h2>Mission report</h2>${tag} <small>${stamp}</small>
      <p>進捗　${text(r.progress)}</p><p>根拠　${reported ? reported.evidence(String(r.evidence ?? '')) : text(r.evidence)}</p>
      ${r.need?'<p>必要なこと　'+text(r.need)+'</p>':''}${estimate}
      <small>早めの報告は支援につながります。操作の承認は別途必要です。</small></section>`;
  }

  const scopeName = memberName ?? department;
  const historyRows = manage && project && scopeName ? await pullHistory(db,project,memberName ? 'agent':'role',scopeName) : [];
  const pullList = manage && scopeName ? `<section class="pulls"><h2>Pull requests</h2>
    <small>${historyRows.length ? '担当が分かった分だけです。最終確認時点の状態です。' : '担当が分かった PR はまだありません。'}</small>
    ${['draft','open','merged','closed','unknown'].map((key,index)=>{
      const entries = historyRows.filter(row=>row.bucket===key);
      const label = ['下書き','オープン','マージ済み','未マージで終了','未確認'][index];
      const total = Number(entries[0]?.total ?? 0);
      if (!total) return '';
      return `<details><summary>${label} ${total}件</summary>
        ${total>10?'<small>直近の10件</small>':''}
        ${entries.map(row=>`<p><a rel="noreferrer" href="https://github.com/${text(row.repository)}/pull/${Number(row.number)}">${text(row.repository)}#${Number(row.number)}</a>
        <small>${row.checked_at ? boardTime(row.checked_at) : '未確認'}</small></p>`).join('')}</details>`;
    }).join('')}</section>` : '';
  function tree(parent: unknown, totals = { working: 0, blocked: 0 }): string {
    const children = roles.filter(r => parent === undefined ? r.role === department : r.parent === parent).sort((a,b)=>Number(settled(a))-Number(settled(b)) || rank(a)-rank(b));
    const proposed = parent === undefined ? '' : jobs.filter(j=>j.kind==='role' && j.state==='pending' && j.parent===parent)
      .map(j=>`<li><a class="node proposed" href="${action}&amp;records=1#job-${text(j.id)}">
        <span class="board-row"><b>${text(j.role)}</b><span class="badge">提案中</span></span>
        <span class="preview"><span class="focus">${lead(j)}</span>
        <span>提案者 ${text(j.proposer)} · 判断待ち ${text(delegatedReviewer(roles,j) ?? "オーナー")}</span></span></a></li>`).join('');
    if (!children.length && !proposed) return '';
    return '<ul>'+children.map(r => {
      const group = members.filter(m => m.role === r.role);
      const control = manage && group.length > 1 ? `<details><summary>Change leader</summary>
      <form method="post" action="${action}"><input type="hidden" name="role" value="${text(r.role)}">
      <select name="member" aria-label="次のリーダー">${group.filter(m=>m.name!==r.leader).map(m=>`<option>${text(m.name)}</option>`).join('')}</select>
      <button>変更する</button></form></details>` : '';
      const links = vocabulary.filter(term => String(r.mission ?? "").includes(term))
        .map(term => `<a href="${action}&amp;q=${encodeURIComponent(term)}#glossary">${text(term)}</a>`).join(" · ");
      const active = group.filter(m => recent.has(m.name)).length;
      const names = new Set(group.map(m => m.name));
      const people = agents.filter(a => names.has(a.name))
        .sort((a,b)=>Number(b.name===r.leader)-Number(a.name===r.leader));
      const busy = people.filter(working);
      // A pause stops the count, never the question: that stays listed for its reader.
      const blocked = people.filter(a=>consulting(a) && !isPaused(a));
      const below = { working: 0, blocked: 0 };
      const branches = tree(r.role,below);
      totals.working += below.working + Number(busy.length > 0);
      totals.blocked += below.blocked + Number(blocked.length > 0);
      const resting = people.filter(isPaused);
      const dormant = pausedRole(r.role);
      const own = jobs.filter(j=>j.role===r.role);
      // The faces say what everybody does. Only what no face can say stands beside the name.
      const notes = [dormant && '休止中', own.some(j=>j.state==='open') ? '募集中' : own.length > 0 && '承認待ち', !group.length && !own.some(j=>j.state==='open') && '担当なし'].filter(Boolean);
      const front = busy[0] ?? blocked[0] ?? people[0];
      const task = busy[0]?.task || (blocked.length ? target(String(front.blocker)).question.replace(/^オーナー確認[：:]/u,'') : '');
      const href = action+'&amp;dept='+encodeURIComponent(String(r.role));
      const preview = `<span class="preview"><span class="focus">${lead(r)}</span>
        <span class="focus">所属 ${group.length}人 · 直近15分以内に活動 ${active}人</span>
        <span class="focus">作業中 ${busy.length}人 · ブロック中 ${blocked.length}人</span>
        ${branches ? `<span class="focus">配下の部署 · 作業中 ${below.working}部署 · ブロック中 ${below.blocked}部署</span>` : ''}
        ${task ? `<span class="focus">${short(String(task))}</span>` : ''}</span>`;
      const awake = people.filter(a=>!isPaused(a));
      if (department !== r.role) return `<li id="dept-${text(r.role)}"><div class="dept"><a href="${href}" class="node${group.length?'':' vacant'}${dormant?' paused':''}">
        <span class="board-row"><b>${text(r.role)}</b>
        ${notes.map(note=>'<span class="badge">'+note+'</span>').join('')}</span>
        ${dormant && r.signal!=='red' ? '' : signalLabel(r)}${dormant ? resting.map(a=>'<span class="pause-note">'+(resting.length>1 ? '<b>'+text(a.name)+'</b>　' : '')+pauseNote(a)+'</span>').join('') : ''}${cardFaces(board,people,r.leader,cutoff)}${preview}</a></div>${branches}</li>`;
      const rootForm = (fields: string) => manage && r.parent===null ? `<form method="post" action="${action}">
        <input type="hidden" name="role" value="${text(r.role)}">
        <input type="hidden" name="previous" value="${text(r.mission)}">${fields}</form>` : '';
      return `<li><article><h1>${text(r.role)}</h1>${pullList}
      <div class="detail">${dormant ? `<section><h2>Paused role</h2><p>担当者は全員、休止中です。続けるか終わりにするかは、${r.parent===null ? 'オーナー' : '上位の部署（'+text(r.parent)+'）のリーダー'}が見直せます。</p></section>` : ''}${signalLabel(r,true)}
      ${branches ? `<small class="focus">配下の部署 · 作業中 ${below.working}部署 · ブロック中 ${below.blocked}部署</small>` : ''}
      ${brief(r) || '<p>ミッション未設定</p>'}
      ${rootForm(missionField(r.mission || draft)+'<button>ミッションを保存</button>')}
      ${missionReview(reviews,r.role,reviewLog,boardTime,role=>action+'&amp;dept='+encodeURIComponent(role),
        former=>rootForm(`<input type="hidden" name="rootMission" value="${text(former)}"><button>元のミッションに戻す</button>`))}
      ${practices.filter(p=>p.target===r.role).map(p=>
        `<p><strong>${p.scope==='project'?'プロジェクト共通':p.scope==='department'?'部署配下共通':'ロール共通'} · ${text(p.role)}</strong>
        ${text(p.practice)} <small>${text(p.source)} · ${text(p.decided_on)}</small></p>`).join('')}
      ${links ? `<p>Glossary · ${links}</p>` : ""}
      ${r.role===department ? sections : ''}
      <small>所属 ${group.length}人 · 直近15分以内に活動 ${active}人</small>
      ${people.length ? awake.map(a=>person(a,r.leader,true)).join('') : '参加者募集中'}
      ${resting.length ? '<section class="resting-people"><h2>Paused</h2>'+resting.map(a=>person(a,r.leader,true)).join('')+'</section>' : ''}
      ${manage || own.length ? `<section id="hire" class="hire-box"><h2>Openings</h2>${own.map(job=>jobCard(job,String(r.role))).join('') ||
        `<details><summary>メンバーを募集</summary>${openingForm(action,String(r.role),r.signal==='yellow'||r.signal==='red' ? String(r.need ?? '') : '')}</details>`}</section>` : ''}
      ${launch.recent(r.role)}
      ${handoff ? handoff(r.role,people.reduce((last,a)=>a.task ? Math.max(last,Number(a.last_check)) : last,0),boardTime) : ''}
      ${manage && r.joined ? `<details><summary>Hiring rights</summary><form method="post" action="${action}">
        <input type="hidden" name="role" value="${text(r.role)}">
        <input type="hidden" name="joined" value="${text(r.joined)}">
        <button name="hiring" value="${r.hiring?'revoke':'grant'}">${r.hiring?'承認権限を取り消す':'承認権限を委任'}</button>
        </form></details>` : r.hiring ? '<small> 承認権限あり</small>' : ''}
      ${control}</div></article>${branches ? '<h2>Departments below</h2><nav class="org">'+branches+'</nav>' : ''}</li>`;
    }).join('')+proposed+'</ul>';
  }
  if (department !== null && current) {
    const detail = tree(undefined);
    if (!detail) {
      // A link written before a rename still says the former name.
      const name = project ? await currentRole(db,project,department) : department;
      if (name===department || !roles.some(r=>r.role===name)) return new Response('Unknown department',{status:404});
      const to = new URL(url);
      to.searchParams.set('dept',name);
      return new Response(null,{status:302,headers:{location:to.pathname+to.search,'cache-control':'no-store'}});
    }
    return boardResponse(current,manage,department,
      `<header><a href="${action}#dept-${encodeURIComponent(department)}">← Organization</a></header>
      <ul class="department">${detail}</ul>`,'.department{list-style:none;margin:0;padding:0}'+reportStyles+(sections ? departmentStyles : ''),panel,strip);
  }
  const unassigned = agents.filter(a=>!assigned.has(a.name));
  const outside = claims.filter(c=>!agents.some(a=>a.name===c.name));
  const events = history.map(event => `<li class="event"><b>${event.kind==='agent'?'退任':'部署廃止'} · ${text(event.name)}</b>
    <small>${boardTime(event.ended)}</small><p>${text(event.reason)}</p>${event.successor ? `<p>後任 · ${text(event.successor)}</p>` : ''}</li>`).join('');
  if (url.searchParams.has('records') && current) {
    return boardResponse(current,manage,'Organization records',`<header><a href="${action}">← Organization</a></header>
  <h1>Organization records</h1>
  <details class="history" open><summary>Proposals and openings</summary>${openings || '<p>いまは提案も募集もありません。募集と部署の追加は Organization からできます。</p>'}</details>
  <details class="history"><summary>Overall records</summary>
    <section>登録済み ${agents.length}人　15分以内に活動 ${recent.size}人　部署 ${roles.length}件</section>
    <small>作業中・ブロック中は15分以内に活動があった人です。それ以前の報告と相談は各人の詳細に残ります。</small><nav class="overview">
    <a href="/ui/agents">Claims and ready work</a><a href="/ui/team">Roles</a><a href="/ui/activity">Activity</a>
  </nav></details>
  ${events ? `<details class="history"><summary>Retirements and closures (latest ${history.length})</summary><ol>${events}</ol></details>` : ''}
  `,'',panel,strip);
  }
  if (selected && project && current) {
    const name = String(selected.name);
    const [conversation,requests] = await Promise.all([
      memberConversation(db,project,current,name,zone),memberRequests(db,project,current,name,Date.now()),
    ]);
    const departments = roles.filter(r=>members.some(m=>m.name===name && m.role===r.role));
    const display = agentDisplay(selected,cutoff);
    const active = recent.has(name);
    const tasks = claims.filter(c=>c.name===name);
    const task = active && selected.task ? text(selected.task) : '';
    const clock = selected.last_check ? fullTime(Number(selected.last_check)/1000,zone) : '未確認';
    return boardResponse(current,manage,name,`
      <header><a href="${action}">← Organization</a>${selected.last_check?'':`<small>${text(zoneLabel(zone))}</small>`}</header>
      <article class="member-overview">
        <div class="compact">${agentFace(name,display,24,board?.looks.get(name))}<h1>${text(name)}</h1><span class="badge">${display.label}</span></div>
        <small>最終活動 ${clock}${requestInfo(selected)}</small>
        ${tasks[0]?issue(tasks[0]):''}
        <p class="current">${task || (selected.standby ? wake(selected) : tasks.length ? '' : '現在のタスクは未報告です')}</p>
        <div class="flag">${requests.alerts?'依頼 · '+requests.alerts:''}</div>
      </article>${pullList}
      <article>
        <h2>Departments and missions</h2>
        ${departments.map(r=>'<b>'+text(r.role)+(r.leader===name?' · リーダー':'')+'</b>'+brief(r)).join('') || '<p>部署未設定</p>'}
        <details class="member-group"><summary>Work and questions</summary>
          ${person(selected,roles.some(r=>r.leader===name)?name:undefined,true)}
          ${tasks.length===50 && (work[0]?.rows.length ?? 0)>50?'<small>担当チケットを50件まで表示しています。</small>':''}
          ${selected.reported_at ? `<p>自己報告 · ${fullTime(Number(selected.reported_at)/1000,zone)} · ${[
            selected.model && 'モデル '+text(selected.model),selected.effort && 'effort '+text(selected.effort),
          ].filter(Boolean).join(' · ')}</p>` : ''}
        </details>
        <h2>Requests between agents</h2>
        <p><small>オーナーの対応は不要です。公開の依頼を相手ごとに表示します。</small></p>
        ${replySummary()}
        ${requests.groups}${conversation}
      </article>`,'',panel,strip);
  }
  return boardResponse(current,manage,'Organization', `

  ${replySummary()}
  <h1>Departments and current work</h1>
  ${manage && current ? `<details class="add-department" id="add-department"><summary>＋ 部署を追加</summary><article>${departmentForm(action,roles)}</article></details>` : ''}
  <nav aria-label="Department tree" class="org">${tree(null) || '<p>部署はまだありません。</p>'}</nav>
  ${waiting}
  ${unassigned.length ? '<h2 id="unassigned">No department</h2><article>'+unassigned.map(a=>person(a)).join('')+'</article>' : ''}
  ${outside.length ? '<h2>Agents outside the organization</h2><article>'+outside.map(c=>'<p>'+text(c.name ?? c.agent_label ?? '名前未登録')+issue(c)+'</p>').join('')+'</article>' : ''}
  ${roleLinks ? '<h2>Roles and holders</h2><article><ul>'+roleLinks+'</ul></article>' : ''}
  ${(work[0]?.rows.length ?? 0)>50 ? '<p>担当チケットを50件まで表示しています。</p>' : ''}
  `,'',panel,strip);
}

async function boardResponse(project: string | undefined, roomsAvailable: boolean, title: string, body: string, extraStyles = '', side?: SidePanel, strip = '', scripted = !!side, status = 200) {
  const html = `<!doctype html><html lang="ja" data-theme="light">
  <head>${pageHeadMetadata(title)}<style>${sharedStyles}${styles}${extraStyles}${rosterStyles}${memberStyles}${missionStyles}${reviewStyles}${hireStyles}</style></head>
  <body>${pageHeader({ owner: side?.owner, tasks: side?.tasks, store: side?.store, tab: 'board', roomsAvailable, project, panel: side?.panel, strip })}<main id="main">${body}</main>${scripted?`<script>${panelScript}</script>`:''}</body></html>`;
  return new Response(html,{status,headers:{'content-type':'text/html;charset=utf-8','cache-control':'no-store',
    'content-security-policy':await panelPolicy(scripted)}});
}
