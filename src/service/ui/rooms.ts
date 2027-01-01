import { projectDirectory } from './project-picker.ts';
import { sidePanel } from './side-panel.ts';
import { faceSvg } from '../../faces/index.ts';
import { knownIssues, linkText } from './links.ts';
import { forumChannels, forumStyles } from './forum.ts';
import { visualBoard, roster } from './roster.ts';
import { rosterStyles, panelScript, panelPolicy } from './panel.ts';
import { roomProject } from '../../records/index.ts';
import type { SqlExecutor } from '../../records/persistence/persistence.ts';
import { styles } from './assets.ts';
import { compactTime, escape, fullTime, pageHeadMetadata, pageHeader, timeTag } from './html.ts';
import { zoneSetting } from './zone.ts';

const text = (value: unknown) => escape(String(value ?? ''));
const states: Record<string,string> = {delivered:'返事待ち',started:'進行中',done:'完了',declined:'辞退'};

// Direct delivery is not recorded as a separate flag. A non-addressed
// delivery proves a room broadcast. Never infer visibility from today's roster.
const visibleTo = (m: string) => `${m}.room <> '#help' AND EXISTS (
  SELECT 1 FROM room_delivery d WHERE d.message=${m}.id AND d.addressed=0)`;
const broadcast = visibleTo('m');

const css = `
main{overflow-wrap:anywhere}
.room-head,.receipts,.room-head form{display:flex;gap:10px;align-items:center;flex-wrap:wrap}
.room-head{justify-content:space-between;margin-bottom:18px}
.room-head select{width:auto;max-width:100%}.room-head form{min-width:0}
.room-layout h1{font-size:21px;margin:0 0 6px}
.room-note,.room-layout small,.room-layout time{color:var(--ink2);font-size:13px}
.chat{margin:10px 0;padding:6px 12px 14px;border:1px solid var(--hair);border-radius:var(--r);background:var(--surface)}
.chat .day{display:flex;align-items:center;gap:12px;margin:16px 0 6px;color:var(--ink2);font-size:13px;font-weight:600}
.chat .day:before,.chat .day:after{content:"";flex:1;border-top:1px solid var(--hair)}
.chat summary{display:flex;align-items:center;gap:4px 12px;min-height:38px;padding:5px 8px;border-radius:8px;cursor:pointer;list-style:none}
.chat summary::-webkit-details-marker{display:none}.chat summary:hover{background:var(--agents-wash)}
.chat summary time{margin-left:auto;flex:none}
.line .who{display:flex;align-items:center;gap:6px;min-width:0}.line .who span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.line .who .from{font-weight:650}.line .who .to{color:var(--ink2)}.line .who svg{flex:none}
.line .what{display:flex;align-items:center;gap:6px;flex:none;font-size:13px;color:var(--ink2)}
.mark{font-size:12px;border-radius:6px;padding:1px 7px;background:var(--agents-wash);color:var(--agents);font-weight:600;white-space:nowrap}
.mark.wait{background:var(--you-wash);color:var(--you)}
.line .body{margin:0 8px 10px 40px;padding:2px 0 4px}.line .body p{white-space:pre-wrap;margin:2px 0 8px;line-height:1.65}
.line .body p a{color:var(--you);text-underline-offset:3px}.line .body p .at{background:var(--you-wash);border-radius:4px;padding:1px 3px;text-decoration:none}
.line .body small a{color:var(--ink2)}
.answers,.notices>div{margin-left:19px;padding-left:10px;border-left:2px solid var(--hair)}
.notices>summary{color:var(--ink2);font-size:13px}.notices>summary:before{content:"▸"}.notices[open]>summary:before{content:"▾"}
.notices .faces{display:flex;gap:2px}
.receipts{font-size:13px;color:var(--ink2)}
.receipts span{background:var(--agents-wash);border-radius:var(--r2);padding:4px 8px}
.line:target>summary{background:var(--you-wash)}.line{scroll-margin-top:90px}
.room-end{scroll-margin-bottom:120px}
.thread{margin:16px 0;padding:0 18px;border:1px solid var(--hair);border-radius:var(--r);background:var(--surface)}
.thread article{padding:18px 0}.thread article+article{border-top:1px solid var(--hair)}
.thread p{white-space:pre-wrap;margin:8px 0;line-height:1.65}
@media(max-width:720px){.thread{padding:0 12px}.chat{padding:4px 4px 12px}
.line>summary{display:grid;grid-template-columns:minmax(0,1fr) auto}.line .who{grid-column:1/-1;flex-wrap:wrap}.line .who span{white-space:normal;overflow-wrap:anywhere}.line .what{padding-left:30px}
.line .body{margin-left:38px}.answers,.notices>div{margin-left:12px;padding-left:4px}}
`;

// Open the message that a link points at. Otherwise start at the newest one.
const chatScript = panelScript+`(()=>{
const show=()=>{
  const target=/^#msg-\\d+$/.test(location.hash)&&document.querySelector(location.hash);
  if(!target)return false;
  for(let box=target.closest('details');box;box=box.parentElement.closest('details'))box.open=true;
  target.scrollIntoView({behavior:'instant'});return true
};
addEventListener('hashchange',show);
if(!show())document.querySelector('.room-end')?.scrollIntoView({block:'end',behavior:'instant'});
})();`;

export async function serveRooms(request: Request, db: SqlExecutor) {
  if (request.method !== 'GET') return new Response(null,{status:405,headers:{allow:'GET'}});
  const url = new URL(request.url);
  const params = url.searchParams;
  const cursor = params.get('before');
  if (cursor !== null && (!/^[1-9][0-9]*$/.test(cursor) || !Number.isSafeInteger(Number(cursor)))) {
    return new Response('Invalid cursor',{status:400});
  }
  const projects = await projectDirectory(db);
  const name = params.get('project') ?? projects.find(p=>p.team)?.name ?? projects[0]?.name;
  const project = name === undefined ? undefined : await roomProject(db,name);
  if (project && !projects.some(p=>p.name===project.current)) return new Response('Unknown project',{status:404});
  const [setting,rooms] = await Promise.all([zoneSetting(db,project?.current),project ? db.batch([{
    sql:`SELECT m.room,count(*) AS total FROM room_messages m
      WHERE m.project=? AND ${broadcast} GROUP BY m.room ORDER BY max(m.id) DESC`,params:[project.key],
  }]).then(([result])=>result.rows) : []]);
  const { zone } = setting;
  const board = project ? await visualBoard(db,project.key) : undefined;
  // A still face: the state of an agent now says nothing about an old message.
  const face = (name: unknown, size: number) => faceSvg({name:String(name),kind:'unknown',...board?.looks.get(String(name)),title:String(name),size,motion:'off'});
  const agentPage = (name: unknown) => '/ui/board?project='+encodeURIComponent(project!.current)+'&amp;agent='+encodeURIComponent(String(name));
  const when = (ms: unknown) => timeTag(Number(ms)/1000,compactTime(Number(ms)/1000,zone));
  const forum = params.get('forum');
  if (forum!==null && (params.has('room') || cursor!==null)) return new Response('Choose one channel',{status:400});
  const forums = project ? await forumChannels(db,project,forum,zone,name=>face(name,24)) : {nav:'',content:''};
  if (forum!==null && !forums.content) return new Response('Unknown forum',{status:404});
  const selected = forum===null ? params.get('room') ?? rooms[0]?.room : undefined;
  if (selected !== undefined && !rooms.some(r=>r.room===selected)) return new Response('Unknown room',{status:404});
  const href = (room: unknown) => '/ui/rooms?project='+encodeURIComponent(project!.current)+'&amp;room='+encodeURIComponent(String(room));
  const nav = rooms.map(r=>`<a href="${href(r.room)}"${r.room===selected?' aria-current="page"':''}>
    <span># ${text(r.room)}</span><small>${text(r.total)}件</small></a>`).join('');
  const page = `SELECT m.id FROM room_messages m
    WHERE m.project=? AND m.room=? AND m.id<? AND ${broadcast} ORDER BY m.id DESC LIMIT 26`;
  const args = [project?.key ?? '',String(selected),Number(cursor ?? Number.MAX_SAFE_INTEGER)];
  const [messages,receipts] = selected ? await db.batch([{
    sql:`SELECT m.id,m.body,m.sent_at,m.reply_to,m.kind,a.name AS writer,
        (SELECT w.name FROM room_messages p JOIN agent_tags w ON w.id=p.writer
          WHERE p.id=m.reply_to AND ${visibleTo('p')}) AS parent_writer,
        (SELECT count(*) FROM room_delivery WHERE message=m.id AND (m.kind='notice' OR addressed=0 OR state IS NOT NULL)) AS delivered,
        (SELECT count(*) FROM room_delivery WHERE message=m.id AND read_at IS NOT NULL) AS seen
      FROM room_messages m JOIN agent_tags a ON a.id=m.writer WHERE m.id IN (${page}) ORDER BY m.id DESC`,params:args,
  },{
    sql:`SELECT d.message,d.state,d.read_at,a.name FROM room_delivery d JOIN agent_tags a ON a.id=d.reader
      WHERE d.message IN (${page}) AND d.addressed=1 ORDER BY d.message,a.name`,params:args,
  }]) : [{rows:[]},{rows:[]}];
  // The page is read newest first and shown oldest first, newest at the end.
  const visible = messages.rows.slice(0,25).reverse();
  const byId = new Map(visible.map(m=>[m.id,m]));
  const issues = await knownIssues(db,visible.map(m=>String(m.body)));
  const active = new Set(board?.agents.map(a=>String(a.name)));
  const mention = (name: string) => active.has(name) ? agentPage(name) : undefined;
  const day = (m: Record<string,unknown>) => fullTime(Number(m.sent_at)/1000,zone).slice(0,10);
  // The divider already says the date, so a message needs its time alone.
  const clock = (m: Record<string,unknown>) => timeTag(Number(m.sent_at)/1000,compactTime(Number(m.sent_at)/1000,zone,Number(m.sent_at)/1000));
  // A reply goes under the first message of its thread on this page.
  const replies = new Map<unknown,Record<string,unknown>[]>();
  const tops = visible.filter(m=>{
    let first = m;
    for (let parent = byId.get(m.reply_to); parent; parent = byId.get(parent.reply_to)) first = parent;
    if (first===m) return true;
    replies.set(first.id,[...(replies.get(first.id) ?? []),m]);
    return false;
  });
  // One line says who wrote to whom, which kind of message it is and where a
  // request stands. The text stays closed, since nobody can read all of it.
  function line(m: Record<string,unknown>, first = m): string {
    const sent = receipts.rows.filter(r=>r.message===m.id);
    const withdrawn = (r: Record<string,unknown>) => m.kind==='request' && r.state===null;
    const mentions = sent.map(r=>
      `<span>@${text(r.name)} · ${withdrawn(r)?'取り下げ':r.read_at===null?'未読':'既読'}${r.state?' · '+text(states[String(r.state)]):''}</span>`).join('');
    const tally = new Map<string,number>();
    if (m.kind==='request') for (const r of sent) {
      const state = withdrawn(r) ? '取り下げ' : states[String(r.state)]!;
      tally.set(state,(tally.get(state) ?? 0)+1);
    }
    const marks = [...tally].map(([state,n])=>`<span class="mark${state===states.delivered || state===states.started?' wait':''}">${state}${sent.length>1?' '+n:''}</span>`).join('');
    const kind = m.kind==='request' ? '依頼' : m.reply_to ? '返答' : '連絡';
    // A parent that this view may not show stays unnamed.
    const to = sent.length ? sent.map(r=>r.name) : m.parent_writer ? [m.parent_writer] : [];
    const target = to.length ? face(to[0],20)+`<span class="to">${text(to.slice(0,2).join('、'))}${to.length>2?` ほか${to.length-2}人`:''}</span>`
      : `<span class="to"># ${text(selected)}</span>`;
    const parent = byId.get(m.reply_to);
    const context = !m.reply_to || parent===first ? ''
      : parent ? `<small><a href="#msg-${text(m.reply_to)}">${text(parent.writer)} への返信</a></small>`
      : m.parent_writer ? `<small><a href="${href(selected)}&amp;before=${Number(m.reply_to)+1}#msg-${text(m.reply_to)}">前の会話への返信</a></small>` : '';
    const writer = active.has(String(m.writer))
      ? `<a href="${agentPage(m.writer)}">${text(m.writer)}</a>` : `${text(m.writer)} · 退任`;
    return `<details class="line" id="msg-${text(m.id)}"><summary>
      <span class="who">${face(m.writer,24)}<span class="from">${text(m.writer)}</span><b aria-label="から">→</b>${target}</span>
      <span class="what">${kind}${marks}</span>${day(first)===day(m) ? clock(m) : when(m.sent_at)}</summary>
      <div class="body">${context}<p>${linkText(String(m.body),issues,mention)}</p>
      <div class="receipts">${writer}<small>既読 ${text(m.seen)} / ${text(m.delivered)}人</small>${mentions}</div></div></details>`;
  }
  // News that asks for nothing and has no answer folds into one line per run.
  let quiet: Record<string,unknown>[] = [];
  const news = () => {
    const run = quiet;
    quiet = [];
    if (!run.length) return '';
    const faces = [...new Set(run.map(m=>m.writer))].slice(0,5).map(writer=>face(writer,20)).join('');
    return `<details class="notices"><summary>連絡 ${run.length}件<span class="faces">${faces}</span>${clock(run.at(-1)!)}</summary>
      <div>${run.map(m=>line(m)).join('')}</div></details>`;
  };
  let thread = '';
  for (const [index,m] of tops.entries()) {
    if (!index || day(tops[index-1]!)!==day(m)) thread += news()+`<div class="day">${day(m).replaceAll('-','/')}</div>`;
    const answers = replies.get(m.id) ?? [];
    if (m.kind!=='request' && !m.reply_to && !answers.length) { quiet.push(m); continue; }
    thread += news()+line(m)+(answers.length ? `<div class="answers">${answers.map(r=>line(r,m)).join('')}</div>` : '');
  }
  thread += news();
  const older = messages.rows.length>25 ? `<a href="${href(selected)}&amp;before=${text(visible[0]?.id)}">↑ 以前の会話</a>` : '';
  const panel = `<nav class="context-links" aria-label="Rooms">${nav || '<p>No rooms</p>'}</nav>${forums.nav}`;
  const side = project ? await sidePanel(db,{projects,project,tab:'rooms',manage:true,url,board,setting,links:()=>panel}) : {panel,owner:[]};
  const strip = project && board ? roster(board,project.current) : '';
  const html = `<!doctype html><html lang="ja" data-theme="light">
    <head>${pageHeadMetadata('Rooms')}<style>${styles}${css}${rosterStyles}${forumStyles}</style></head>
    <body>${pageHeader({owner:side.owner,tab:'rooms',roomsAvailable:true,panel:side.panel,strip,project:project?.current})}<main id="main">
    <div class="room-head">${project?`<a href="/ui/board?project=${encodeURIComponent(project.current)}">Organization</a>`:''}</div>
    <div class="room-layout">
    ${forums.content || `<h1>${selected?'# '+text(selected):'Rooms'}</h1>
    <div class="room-note">ルームの全員に届いた会話だけを表示します。行を押すと本文が開きます。ここで読んでも既読は付きません。</div>
    ${older?'<p>'+older+'</p>':''}
    ${thread?'<div class="chat">'+thread+'</div>':'<p>表示できる会話はありません。</p>'}
    ${cursor && selected?`<p><a href="${href(selected)}">最新の会話 ↓</a></p>`:''}<div class="room-end"></div>`}
    </div></main><script>${chatScript}</script></body></html>`;
  return new Response(html,{headers:{'content-type':'text/html;charset=utf-8','cache-control':'no-store',
    'content-security-policy':await panelPolicy(true,chatScript)}});
}
