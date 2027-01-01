import { projectDirectory, projectPicker, panelSettings } from './project-picker.ts';
import { faceSvg } from '../../faces/index.ts';
import { knownIssues, linkText } from './links.ts';
import { forumChannels, forumStyles } from './forum.ts';
import { ownerItems } from './attention.ts';
import { visualBoard, roster } from './roster.ts';
import { rosterStyles, panelScript, panelPolicy } from './panel.ts';
import { roomProject } from '../../records/index.ts';
import type { SqlExecutor } from '../../records/persistence/persistence.ts';
import { styles } from './assets.ts';
import { compactTime, escape, fullTime, pageHeadMetadata, pageHeader, timeTag } from './html.ts';
import { zoneSetting } from './zone.ts';

const text = (value: unknown) => escape(String(value ?? ''));
const states: Record<string,string> = {delivered:'依頼中',started:'進行中',done:'完了',declined:'辞退'};

// Direct delivery is not recorded as a separate flag. A non-addressed
// delivery proves a room broadcast. Never infer visibility from today's roster.
const visibleTo = (m: string) => `${m}.room <> '#help' AND EXISTS (
  SELECT 1 FROM room_delivery d WHERE d.message=${m}.id AND d.addressed=0)`;
const broadcast = visibleTo('m');

// A conversation reads on while one writer keeps going without a long break.
const pause = 10 * 60_000;
const css = `
main{overflow-wrap:anywhere}
.room-head,.byline,.receipts,.room-head form{display:flex;gap:10px;align-items:center;flex-wrap:wrap}
.room-head,.byline{justify-content:space-between}.room-head{margin-bottom:18px}
.room-head select{width:auto;max-width:100%}.room-head form{min-width:0}
.room-layout h1{font-size:21px;margin:0 0 6px}
.room-note,.room-layout small,.room-layout time{color:var(--ink2);font-size:13px}
.chat{margin:10px 0;padding:6px 18px 18px;border:1px solid var(--hair);border-radius:var(--r);background:var(--surface)}
.chat .day{display:flex;align-items:center;gap:12px;margin:18px 0 6px;color:var(--ink2);font-size:13px;font-weight:600}
.chat .day:before,.chat .day:after{content:"";flex:1;border-top:1px solid var(--hair)}
.msg{display:grid;grid-template-columns:36px minmax(0,1fr);gap:0 12px;padding:10px 8px 4px;border-radius:10px}
.msg>svg{margin-top:2px}.msg.more{padding-top:2px}.msg.more>time{font-size:11px;line-height:1.9;text-align:right;overflow:hidden;white-space:nowrap}
.msg .from{display:flex;flex-wrap:wrap;align-items:baseline;gap:2px 10px}.msg .from a{color:var(--ink);font-weight:700;text-decoration:none}.msg .from a:hover{text-decoration:underline}
.msg p{white-space:pre-wrap;margin:2px 0 4px;line-height:1.65}.msg p a{color:var(--you);text-underline-offset:3px}.msg p .at{background:var(--you-wash);border-radius:4px;margin:0;padding:1px 3px;text-decoration:none}
.msg summary{cursor:pointer;color:var(--ink2);font-size:13px;padding:3px 0}.msg .receipts{padding:4px 0 8px}
.mark{display:inline-block;font-size:12px;border-radius:6px;padding:1px 7px;background:var(--agents-wash);color:var(--agents);font-weight:600}
.msg .replies>summary{display:flex;align-items:center;gap:6px;color:var(--you);font-weight:600;list-style:none}.msg .replies>summary::-webkit-details-marker{display:none}
.msg .replies>summary:before{content:"▸"}.msg .replies[open]>summary:before{content:"▾"}
.replies>div{border-left:2px solid var(--hair);padding-left:10px}.replies .msg{grid-template-columns:24px minmax(0,1fr)}
.receipts{font-size:13px;color:var(--ink2)}
.receipts span{background:var(--agents-wash);border-radius:var(--r2);padding:4px 8px}
.msg:target{background:var(--you-wash);scroll-margin-top:90px}
.room-end{scroll-margin-bottom:120px}
.thread{margin:16px 0;padding:0 18px;border:1px solid var(--hair);border-radius:var(--r);background:var(--surface)}
.thread article{padding:18px 0}.thread article+article{border-top:1px solid var(--hair)}
.thread p{white-space:pre-wrap;margin:8px 0;line-height:1.65}
@media(max-width:720px){.thread{padding:0 12px}.chat{padding:4px 6px 12px}.msg{gap:0 9px;padding-inline:4px}}
`;

// Open a folded reply that a link points at. Otherwise start at the newest message.
const chatScript = panelScript+`(()=>{
const show=()=>{
  const target=/^#msg-\\d+$/.test(location.hash)&&document.querySelector(location.hash);
  if(!target)return false;
  for(let box=target.parentElement.closest('details');box;box=box.parentElement.closest('details'))box.open=true;
  target.scrollIntoView({behavior:'instant'});return true
};
addEventListener('hashchange',show);
if(!show())document.querySelector('.room-end')?.scrollIntoView({block:'end',behavior:'instant'});
})();`;

export async function serveRooms(request: Request, db: SqlExecutor) {
  if (request.method !== 'GET') return new Response(null,{status:405,headers:{allow:'GET'}});
  const params = new URL(request.url).searchParams;
  const cursor = params.get('before');
  if (cursor !== null && (!/^[1-9][0-9]*$/.test(cursor) || !Number.isSafeInteger(Number(cursor)))) {
    return new Response('Invalid cursor',{status:400});
  }
  const projects = await projectDirectory(db);
  const name = params.get('project') ?? projects.find(p=>p.team)?.name ?? projects[0]?.name;
  const project = name === undefined ? undefined : await roomProject(db,name);
  if (project && !projects.some(p=>p.name===project.current)) return new Response('Unknown project',{status:404});
  const [{zone,editable},rooms] = await Promise.all([zoneSetting(db,project?.current),project ? db.batch([{
    sql:`SELECT m.room,count(*) AS total FROM room_messages m
      WHERE m.project=? AND ${broadcast} GROUP BY m.room ORDER BY max(m.id) DESC`,params:[project.key],
  }]).then(([result])=>result.rows) : []]);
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
        EXISTS(SELECT 1 FROM room_messages p WHERE p.id=m.reply_to AND ${visibleTo('p')}) AS parent_visible,
        (SELECT count(*) FROM room_delivery WHERE message=m.id AND (m.kind='notice' OR addressed=0 OR state IS NOT NULL)) AS delivered,
        (SELECT count(*) FROM room_delivery WHERE message=m.id AND read_at IS NOT NULL) AS seen
      FROM room_messages m JOIN agent_tags a ON a.id=m.writer WHERE m.id IN (${page}) ORDER BY m.id DESC`,params:args,
  },{
    sql:`SELECT d.message,d.state,d.read_at,a.name FROM room_delivery d JOIN agent_tags a ON a.id=d.reader
      WHERE d.message IN (${page}) AND d.addressed=1 ORDER BY d.message,a.name`,params:args,
  }]) : [{rows:[]},{rows:[]}];
  // The page is read newest first and shown like a chat, newest at the end.
  const visible = messages.rows.slice(0,25).reverse();
  const byId = new Map(visible.map(m=>[m.id,m]));
  const issues = await knownIssues(db,visible.map(m=>String(m.body)));
  const active = new Set(board?.agents.map(a=>String(a.name)));
  const mention = (name: string) => active.has(name) ? agentPage(name) : undefined;
  const day = (m: Record<string,unknown>) => fullTime(Number(m.sent_at)/1000,zone).slice(0,10);
  // The divider already says the date, so a message needs its time alone.
  const clock = (m: Record<string,unknown>) => timeTag(Number(m.sent_at)/1000,compactTime(Number(m.sent_at)/1000,zone,Number(m.sent_at)/1000));
  // A reply folds under the first message of its thread on this page.
  const replies = new Map<unknown,Record<string,unknown>[]>();
  const tops = visible.filter(m=>{
    let first = m;
    for (let parent = byId.get(m.reply_to); parent; parent = byId.get(parent.reply_to)) first = parent;
    if (first===m) return true;
    replies.set(first.id,[...(replies.get(first.id) ?? []),m]);
    return false;
  });
  function message(m: Record<string,unknown>, size: number, previous?: Record<string,unknown>, first = m): string {
    const time = day(first)===day(m) ? clock(m) : when(m.sent_at);
    const sent = receipts.rows.filter(r=>r.message===m.id);
    const answers = replies.get(m.id) ?? [];
    const withdrawn = (r: Record<string,unknown>) => m.kind==='request' && r.state===null;
    const mentions = sent.map(r=>
      `<span>@${text(r.name)} · ${withdrawn(r)?'取り下げ':r.read_at===null?'未読':'既読'}${r.state?' · '+text(states[String(r.state)]):''}</span>`).join('');
    const tally = new Map<string,number>();
    if (m.kind==='request') for (const r of sent) {
      const state = withdrawn(r) ? '取り下げ' : states[String(r.state)]!;
      tally.set(state,(tally.get(state) ?? 0)+1);
    }
    const mark = m.kind==='request' ? `<span class="mark">依頼${[...tally].map(([state,n])=>' · '+state+(sent.length>1?' '+n:'')).join('')}</span>` : '';
    // Name a parent outside this page only when this view may show it.
    const parent = byId.get(m.reply_to);
    const reply = !m.reply_to || (parent && replies.has(parent.id)) ? ''
      : parent ? `<small><a href="#msg-${text(m.reply_to)}">${text(parent.writer)} への返信</a></small>`
      : m.parent_visible ? `<small><a href="${href(selected)}&amp;before=${Number(m.reply_to)+1}#msg-${text(m.reply_to)}">前の会話への返信</a></small>` : '<small>返信</small>';
    const more = previous && previous.writer===m.writer && day(previous)===day(m) && !reply
      && !replies.has(previous.id) && Number(m.sent_at)-Number(previous.sent_at)<pause;
    const name = active.has(String(m.writer))
      ? `<a href="${agentPage(m.writer)}">${text(m.writer)}</a>` : `<b>${text(m.writer)}</b><small>退任</small>`;
    const faces = [...new Set(answers.map(r=>r.writer))].slice(0,5).map(writer=>face(writer,16)).join('');
    return `<article class="msg${more?' more':''}" id="msg-${text(m.id)}">${more?time:face(m.writer,size)}
      <div>${more?'':`<div class="from">${name}${time}${reply}</div>`}
      <p>${linkText(String(m.body),issues,mention)}</p>${mark}
      <details><summary>既読 ${text(m.seen)} / ${text(m.delivered)}人</summary><div class="receipts">${mentions || 'ルーム全体'}</div></details>
      ${answers.length?`<details class="replies"><summary>${faces}返信 ${answers.length}件　<small>最後 ${day(answers.at(-1)!)===day(m)?clock(answers.at(-1)!):when(answers.at(-1)!.sent_at)}</small></summary>
        <div>${answers.map(r=>message(r,24,undefined,m)).join('')}</div></details>`:''}</div></article>`;
  }
  const thread = tops.map((m,index)=>{
    const previous = tops[index-1];
    return (previous && day(previous)===day(m) ? '' : `<div class="day">${day(m).replaceAll('-','/')}</div>`)+message(m,36,previous);
  }).join('');
  const older = messages.rows.length>25 ? `<a href="${href(selected)}&amp;before=${text(visible[0]?.id)}">↑ 以前の会話</a>` : '';
  const panel = `<nav class="context-links" aria-label="Rooms">${nav || '<p>No rooms</p>'}</nav>${forums.nav}`+(project && board?projectPicker(projects,project.current,'rooms',true,params,panelSettings(project.current,true,board.language,zone,editable,true),zone):'');
  const owner = project ? await ownerItems(db,project.current,board) : [];
  const strip = project && board ? roster(board,project.current) : '';
  const html = `<!doctype html><html lang="ja" data-theme="light">
    <head>${pageHeadMetadata('Rooms')}<style>${styles}${css}${rosterStyles}${forumStyles}</style></head>
    <body>${pageHeader({owner,tab:'rooms',roomsAvailable:true,panel,strip,project:project?.current})}<main id="main">
    <div class="room-head">${project?`<a href="/ui/board?project=${encodeURIComponent(project.current)}">Organization</a>`:''}</div>
    <div class="room-layout">
    ${forums.content || `<h1>${selected?'# '+text(selected):'Rooms'}</h1>
    <div class="room-note">ルームの全員に届いた会話だけを表示します。ここで読んでも既読は付きません。</div>
    ${older?'<p>'+older+'</p>':''}
    ${thread?'<div class="chat">'+thread+'</div>':'<p>表示できる会話はありません。</p>'}
    ${cursor && selected?`<p><a href="${href(selected)}">最新の会話 ↓</a></p>`:''}<div class="room-end"></div>`}
    </div></main><script>${chatScript}</script></body></html>`;
  return new Response(html,{headers:{'content-type':'text/html;charset=utf-8','cache-control':'no-store',
    'content-security-policy':await panelPolicy(true,chatScript)}});
}
