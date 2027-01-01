import type { SqlExecutor } from '../../records/persistence/persistence.ts';
import { escape, compactTime, timeTag } from './html.ts';

export const memberStyles = `
.member-conversation{overflow-wrap:anywhere}
.member-group{border-top:1px solid var(--hair);margin:0}
.member-group summary{padding:14px 0;color:var(--ink);font-weight:600}
.member-group ol{list-style:none;margin:0;padding:0}
.message-line{display:grid;grid-template-columns:minmax(0,22%) minmax(0,1fr) auto auto;gap:9px;align-items:center;min-height:44px;text-decoration:none}
.message-line>*{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.message-line span{text-decoration:underline}
.message-line small{color:var(--ink2);font-size:12px}
.message-line.speech{grid-template-columns:minmax(0,22%) minmax(0,1fr) auto}
.member-overview h1{margin:0;font-size:20px}
.member-overview .work-link{display:block}
.member-overview .current,.member-overview .work-link{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden}
.member-overview .compact{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.member-overview .flag{color:var(--ink2);font-size:13px;min-height:1.6em}
@media(max-width:520px){.message-line{gap:5px;font-size:13px}.message-line small{font-size:11px}}
.member-conversation ol{list-style:none;margin:0;padding:0}
.member-conversation li{border-top:1px solid var(--hair);padding:12px 0}
.member-conversation small{color:var(--ink2)}
.member-conversation p{white-space:pre-wrap;margin:6px 0;line-height:1.65}
`;

export async function memberConversation(db: SqlExecutor, roomKey: string, project: string, name: string, zone: string): Promise<string> {
  // Match Rooms: only an unaddressed delivery proves a broadcast.
  const [messages,profiles] = await db.batch([{
    sql: `SELECT m.id,m.room,m.sent_at,substr(m.body,1,160) AS body FROM room_messages m
      JOIN agent_tags a ON a.project=m.project AND a.id=m.writer
      WHERE m.project=? AND a.name=? AND m.room <> '#help'
        AND EXISTS (SELECT 1 FROM room_delivery d WHERE d.message=m.id AND d.addressed=0)
      ORDER BY m.id DESC LIMIT 5`,
    params: [roomKey,name],
  },{
    sql: `SELECT body FROM memories WHERE project=? AND title=?
      ORDER BY updated_at DESC,id LIMIT 2`,params:[project,'Agent capabilities: '+name],
  }]);
  const declaration = profiles.rows.length > 1 ? '同じ名前の申告が複数あります。本人に確認してください。'
    : profiles.rows.length ? String(profiles.rows[0].body) : '未登録';
  const items = messages.rows.map(m => {
    const seconds = Number(m.sent_at)/1000;
    return `<li><a class="message-line speech" href="${roomLink(project,m)}"><b># ${escape(String(m.room))}</b>
      <span>${headline(m.body)}</span><small>${timeTag(seconds,compactTime(seconds,zone))}</small></a></li>`;
  }).join('');
  return `<div class="member-conversation"><details class="member-group"><summary>Recent public messages</summary>
    ${items ? '<ol>'+items+'</ol>' : '<p>表示できる公開発言はありません。</p>'}</details>
    <details class="member-group"><summary>Start and wake</summary>
    <p>${escape(declaration)}</p>
    <small>プロジェクトで共有している申告です。採用や操作の許可は別に確認します。</small></details></div>`;
}

// Read only declarations for current members. Room membership follows the
// stable key, while memory moves to the current project name on rename.
export async function capabilityList(db: SqlExecutor, roomKey: string, project: string): Promise<string> {
  const [result] = await db.batch([{
    sql: `SELECT a.name, count(m.id) AS reports,
      CASE WHEN count(m.id)=1 THEN substr(m.body,1,501) END AS preview
      FROM agent_tags a LEFT JOIN memories m
        ON m.project=? AND m.title='Agent capabilities: ' || a.name
      WHERE a.project=? AND NOT EXISTS (SELECT 1 FROM retired_agents r WHERE r.agent=a.id)
      GROUP BY a.id ORDER BY (count(m.id)=1) DESC,a.name`,
    params:[project,roomKey],
  }]);
  const reported = result.rows.filter(r=>r.reports===1).length;
  const cards = result.rows.map(row=>{
    const name = String(row.name);
    const href = '/ui/board?project='+encodeURIComponent(project)+'&amp;agent='+encodeURIComponent(name);
    const preview = Array.from(String(row.preview ?? ''));
    const report = row.reports === 0 ? '未登録' : row.reports !== 1 ? '同じ名前の申告が複数あります。本人に確認してください。'
      : preview.slice(0,500).join('') || '記載なし';
    return `<article><b><a href="${href}">${escape(name)}</a></b>
      <p class="pre">${escape(report)}</p>${preview.length>500?`<a href="${href}">全文を見る</a>`:''}</article>`;
  }).join('');
  return `<h1>Start and wake</h1>
    <p>申告を表示できる人　${reported} / ${result.rows.length}人</p>
    <p>起動できる種類、呼び起こせる相手、自分が起きる契機についての共有申告です。未登録は「できない」という意味ではありません。操作の許可は別に確認します。</p>
    <div class="capabilities">${cards}</div>`;
}

// Keep the same audience as Rooms. Each recipient has an independent state.
// Limit each direction separately, after counting all open deliveries.
export async function memberRequests(db: SqlExecutor, roomKey: string, project: string, name: string, now: number) {
  const [result] = await db.batch([{
    sql: `WITH pending AS (
      SELECT m.id,m.room,m.sent_at,substr(m.body,1,160) AS heading,
        a.name=? AS incoming,CASE WHEN a.name=? THEN w.name ELSE a.name END AS peer,
        d.read_at,d.state,d.expected,
        CASE WHEN d.state='started' AND d.expected<? THEN 2 WHEN d.read_at IS NULL THEN 1 ELSE 0 END AS alert
      FROM room_messages m JOIN room_delivery d ON d.message=m.id
      JOIN agent_tags w ON w.id=m.writer JOIN agent_tags a ON a.id=d.reader
      WHERE m.project=? AND m.kind='request' AND m.room<>'#help'
        AND d.addressed=1 AND d.state IN ('delivered','started') AND (w.name=? OR a.name=?)
        AND NOT EXISTS (SELECT 1 FROM retired_agents WHERE agent IN (w.id,a.id))
        AND EXISTS (SELECT 1 FROM room_delivery copy WHERE copy.message=m.id AND copy.addressed=0)
    ), ranked AS (
      SELECT *,count(*) OVER (PARTITION BY incoming) AS total,
        sum(alert=1) OVER () AS unread,sum(alert=2) OVER () AS overdue,
        row_number() OVER (PARTITION BY incoming ORDER BY alert DESC,sent_at,id,peer) AS position
      FROM pending
    ) SELECT * FROM ranked WHERE position<=20 ORDER BY incoming DESC,position`,
    params:[name,name,now,roomKey,name,name],
  }]);
  const first = result.rows[0];
  const alerts = first ? [first.unread && '未読 '+first.unread+'件',first.overdue && '予定超過 '+first.overdue+'件'].filter(Boolean).join(' · ') : '';
  const groups = [1,0].map(direction=>{
    const rows = result.rows.filter(r=>r.incoming===direction);
    const total = Number(rows[0]?.total ?? 0);
    const items = rows.map(r=>{
      const age = Math.max(0,Math.floor((now-Number(r.sent_at))/60000));
      const elapsed = age<1?'1分未満':age<60?age+'分':age<1440?Math.floor(age/60)+'時間':Math.floor(age/1440)+'日';
      const state = r.alert===2?'予定超過':r.state==='started'?'作業中':r.read_at===null?'未読':'既読・未着手';
      return `<li><a class="message-line" href="${roomLink(project,r)}"><b>${escape(String(r.peer))}</b>
        <span>${headline(r.heading)}</span><small>${state}</small><small>${elapsed}</small></a></li>`;
    }).join('');
    return `<details class="member-group"><summary>${direction?'Requests received':'Requests sent'} · ${total}</summary>
      ${items?'<ol>'+items+'</ol>':''}${total>20?'<small>予定超過、未読の順に20件まで表示</small>':''}</details>`;
  });
  return {alerts,groups:groups.join('')};
}

function roomLink(project: string, row: Record<string,unknown>) {
  return '/ui/rooms?project='+encodeURIComponent(project)+'&amp;room='+encodeURIComponent(String(row.room))+'&amp;before='+(Number(row.id)+1)+'#msg-'+Number(row.id);
}

function headline(value: unknown) {
  const line = String(value).trim().split(/[\r\n]/)[0]!.trim();
  const short = line.match(/^\[([^\]]+)\]/)?.[1] ?? line;
  const letters = Array.from(short);
  return escape(letters.slice(0,36).join('')+(letters.length>36?'…':'')) || '発言を見る';
}
