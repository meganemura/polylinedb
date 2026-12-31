import type { SqlExecutor } from '../../records/persistence/persistence.ts';
import { escape, fullTime, timeTag } from './html.ts';

export const memberStyles = `
.member-conversation{overflow-wrap:anywhere}
.member-conversation ol{list-style:none;margin:0;padding:0}
.member-conversation li{border-top:1px solid var(--hair);padding:12px 0}
.member-conversation small{color:var(--ink2)}
.member-conversation p{white-space:pre-wrap;margin:6px 0;line-height:1.65}
`;

export async function memberConversation(db: SqlExecutor, roomKey: string, project: string, name: string): Promise<string> {
  // Match Rooms: only an unaddressed delivery proves a broadcast.
  const [messages,profiles] = await db.batch([{
    sql: `SELECT m.id,m.room,m.sent_at,m.body FROM room_messages m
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
    const id = Number(m.id);
    const room = String(m.room);
    const seconds = Number(m.sent_at)/1000;
    const href = `/ui/rooms?project=${encodeURIComponent(project)}&amp;room=${encodeURIComponent(room)}&amp;before=${id+1}#msg-${id}`;
    return `<li><a href="${href}"># ${escape(room)} で発言を見る</a>
      <small>${timeTag(seconds,fullTime(seconds))}</small><p>${escape(String(m.body))}</p></li>`;
  }).join('');
  return `<div class="member-conversation"><h2>起動・呼び起こし</h2>
    <p>${escape(declaration)}</p>
    <small>プロジェクトで共有している申告です。採用や操作の許可は別に確認します。</small>
    <h2>最近の公開発言</h2>
    ${items ? '<ol>'+items+'</ol>' : '<p>表示できる公開発言はありません。</p>'}</div>`;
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
  return `<h1>起動・呼び起こし一覧</h1>
    <p>申告を表示できる人　${reported} / ${result.rows.length}人</p>
    <p>起動できる種類、呼び起こせる相手、自分が起きる契機についての共有申告です。未登録は「できない」という意味ではありません。操作の許可は別に確認します。</p>
    <div class="capabilities">${cards}</div>`;
}
