import { projectDirectory, projectPicker, panelSettings } from './project-picker.ts';
import { forumChannels, forumStyles } from './forum.ts';
import { visualBoard, roster } from './roster.ts';
import { rosterStyles, panelScript, panelPolicy } from './panel.ts';
import { roomProject } from '../../records/index.ts';
import type { SqlExecutor } from '../../records/persistence/persistence.ts';
import { styles } from './assets.ts';
import { compactTime, escape, pageHeadMetadata, pageHeader, timeTag } from './html.ts';
import { zoneSetting } from './zone.ts';

const text = (value: unknown) => escape(String(value ?? ''));
const states: Record<string,string> = {delivered:'依頼中',started:'進行中',done:'完了',declined:'辞退'};

// Direct delivery is not recorded as a separate flag. A non-addressed
// delivery proves a room broadcast. Never infer visibility from today's roster.
const broadcast = `m.room <> '#help' AND EXISTS (
  SELECT 1 FROM room_delivery d WHERE d.message=m.id AND d.addressed=0)`;
const css = `
main{overflow-wrap:anywhere}
.room-head,.byline,.receipts,.room-head form{display:flex;gap:10px;align-items:center;flex-wrap:wrap}
.room-head,.byline{justify-content:space-between}.room-head{margin-bottom:18px}
.room-head select{width:auto;max-width:100%}.room-head form{min-width:0}
.room-layout h1{font-size:21px;margin:0 0 6px}
.room-note,.room-layout small,.room-layout time{color:var(--ink2);font-size:13px}
.thread{margin:16px 0;padding:0 18px;border:1px solid var(--hair);border-radius:var(--r);background:var(--surface)}
.thread article{padding:18px 0}.thread article+article{border-top:1px solid var(--hair)}
.thread p{white-space:pre-wrap;margin:8px 0;line-height:1.65}
.receipts{font-size:13px;color:var(--ink2)}
.receipts span{background:var(--agents-wash);border-radius:var(--r2);padding:4px 8px}
.thread article:target{outline:2px solid var(--agents);scroll-margin-top:90px}
@media(max-width:720px){.thread{padding:0 12px}}
`;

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
  const when = (ms: unknown) => timeTag(Number(ms)/1000,compactTime(Number(ms)/1000,zone));
  const forum = params.get('forum');
  if (forum!==null && (params.has('room') || cursor!==null)) return new Response('Choose one channel',{status:400});
  const forums = project ? await forumChannels(db,project,forum,zone) : {nav:'',content:''};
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
        (SELECT count(*) FROM room_delivery WHERE message=m.id AND (m.kind='notice' OR addressed=0 OR state IS NOT NULL)) AS delivered,
        (SELECT count(*) FROM room_delivery WHERE message=m.id AND read_at IS NOT NULL) AS seen
      FROM room_messages m JOIN agent_tags a ON a.id=m.writer WHERE m.id IN (${page}) ORDER BY m.id DESC`,params:args,
  },{
    sql:`SELECT d.message,d.state,d.read_at,a.name FROM room_delivery d JOIN agent_tags a ON a.id=d.reader
      WHERE d.message IN (${page}) AND d.addressed=1 ORDER BY d.message,a.name`,params:args,
  }]) : [{rows:[]},{rows:[]}];
  const visible = messages.rows.slice(0,25);
  const thread = visible.map(m=>{
    const mentions = receipts.rows.filter(r=>r.message===m.id).map(r=>
      `<span>@${text(r.name)} · ${m.kind==='request' && r.state===null?'取り下げ':r.read_at===null?'未読':'既読'}${r.state?' · '+text(states[String(r.state)]):''}</span>`).join('');
    const parent = visible.find(row=>row.id===m.reply_to);
    const reply = parent
      ? `<a href="#msg-${text(m.reply_to)}">${text(parent.writer)} への返信</a>` : m.reply_to?'返信':'';
    return `<article id="msg-${text(m.id)}"><div class="byline"><b>${text(m.writer)}</b>
      <small>${when(m.sent_at)}</small></div>
      <small>${m.kind==='request'?'依頼':'連絡'}　${reply}</small>
      <p>${text(m.body)}</p><div class="receipts">${mentions || 'ルーム全体'}　既読 ${text(m.seen)} / ${text(m.delivered)}人</div></article>`;
  }).join('');
  const older = messages.rows.length>25 ? `<a href="${href(selected)}&amp;before=${text(visible.at(-1)?.id)}">以前の会話 →</a>` : '';
  const board = project ? await visualBoard(db,project.key) : undefined;
  const panel = `<nav class="context-links" aria-label="ルーム">${nav || '<p>ルームはありません</p>'}</nav>${forums.nav}`+(project && board?projectPicker(projects,project.current,'rooms',true,params,panelSettings(project.current,true,board.language,zone,editable,true),zone):'');
  const strip = project && board ? roster(board,project.current) : '';
  const html = `<!doctype html><html lang="ja" data-theme="light">
    <head>${pageHeadMetadata('Rooms')}<style>${styles}${css}${rosterStyles}${forumStyles}</style></head>
    <body>${pageHeader({tab:'rooms',roomsAvailable:true,panel,strip,project:project?.current})}<main id="main">
    <div class="room-head">${project?`<a href="/ui/board?project=${encodeURIComponent(project.current)}">部署を見る</a>`:''}</div>
    <div class="room-layout">
    ${forums.content || `<h1>${selected?'# '+text(selected):'ルーム'}</h1>
    <div class="room-note">一斉配信を確認できる会話だけを新しい順に表示します。ここで読んでも既読は付きません。</div>
    ${thread?'<div class="thread">'+thread+'</div>':'<p>表示できる会話はありません。</p>'}
    <div class="byline">${cursor && selected?`<a href="${href(selected)}">← 最新の会話</a>`:''}${older}</div>`}
    </div></main><script>${panelScript}</script></body></html>`;
  return new Response(html,{headers:{'content-type':'text/html;charset=utf-8','cache-control':'no-store',
    'content-security-policy':await panelPolicy(true)}});
}
