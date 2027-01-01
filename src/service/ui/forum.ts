import type { SqlExecutor } from '../../records/persistence/persistence.ts';
import { bodyAfterTitle, compactTime, escape, timeTag, title } from './html.ts';

type Row = Record<string,unknown>;
const text = (value: unknown) => escape(String(value ?? ''));
const issueLink = (id: unknown) => `<a href="/ui/i/${encodeURIComponent(String(id))}">${text(id)}</a>`;
function when(ms: unknown, zone: string) {
  const seconds = Number(ms)/1000;
  // Allow a full day for local offsets at either end of the JS Date range.
  return Math.abs(seconds) <= 8.64e12 - 86400 ? timeTag(seconds,compactTime(seconds,zone)) : '時刻不明';
}

export const forumStyles = `
.forums{border-top:1px solid var(--hair);padding-top:10px}
.forums summary{padding:8px 10px;font-size:14px;color:var(--ink2)}
.forums summary,.discussion summary{cursor:pointer}
.forums a{display:grid;grid-template-columns:minmax(0,1fr) auto}
.forums a span{overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.forums a small{color:var(--agents);font-weight:700}
.forums details a,.forums details small{color:var(--ink2);font-weight:400}
.discussion .phase{color:var(--agents);font-weight:700;font-size:14px}
.discussion h1{margin:8px 0;line-height:1.4}
.discussion .byline{color:var(--ink2);font-size:14px}
.discussion h2{font-size:17px;margin:22px 0 10px}
.discussion summary{padding:10px 0;color:var(--ink2)}
.discussion p{white-space:pre-wrap;line-height:1.7}
.discussion a{color:var(--you);text-underline-offset:3px}
.discussion .who{display:inline-flex;align-items:center;gap:7px;overflow-wrap:anywhere}.discussion .who svg{flex:none}
.forum-grid{width:100%;table-layout:fixed;background:var(--surface);border-spacing:0;border:1px solid var(--hair);border-radius:var(--r2);text-align:left;font-size:14px}
.forum-grid th,.forum-grid td{padding:10px 14px}
.forum-grid tr>*+*{text-align:center;width:20%}
.forum-grid thead th{color:var(--ink2);font-weight:500}
.forum-grid tbody tr>*{border-top:1px solid var(--hair)}
.forum-grid small{display:block;font-weight:400}
.forum-grid .posted{color:var(--land);font-weight:700}
.forum-grid .absent{color:var(--ink2)}
.discussion .room-note{margin-top:10px}
@media(max-width:600px){.forum-grid th,.forum-grid td{padding:9px 6px}.forum-grid tr>*+*{width:23%}}
`;

function phase(f: Row) {
  if (f.closed) return '終了';
  if (f.round===0) return '結論の作成中';
  return f.first ? '議論中' : '募集中';
}

// The owner UI has no participating session. It never fetches private drafts.
// Only a closed, project-scoped forum can supply published entry text.
export async function forumChannels(db: SqlExecutor, project: {key:string;current:string}, selected: string | null, zone: string, face: (name: unknown) => string) {
  const [schema] = await db.batch([{sql:"SELECT 1 FROM sqlite_schema WHERE type='table' AND name='forums'",params:[]}]);
  if (!schema.rows.length) return {nav:'',content:''};
  const [list] = await db.batch([{
    sql:`SELECT f.issue_id,substr(i.body,1,160) AS heading,f.round,f.conclusion IS NOT NULL AS closed,
        EXISTS(SELECT 1 FROM forum_entries e WHERE e.issue_id=f.issue_id AND e.round=1) AS first
      FROM forum_rounds f JOIN issues i ON i.id=f.issue_id
      WHERE f.project=? AND i.project=? ORDER BY closed,f.first_due DESC,f.issue_id`,
    params:[project.key,project.current],
  }]);
  const channel = (f: Row) => {
    const href = '/ui/rooms?project='+encodeURIComponent(project.current)+'&amp;forum='+encodeURIComponent(String(f.issue_id));
    return `<a href="${href}"${f.issue_id===selected?' aria-current="page"':''}>
      <span>${text(title(String(f.heading)) || f.issue_id)}</span><small>${phase(f)}</small></a>`;
  };
  const active = list.rows.filter(f=>!f.closed);
  const history = list.rows.filter(f=>f.closed);
  const current = list.rows.find(f=>f.issue_id===selected);
  const nav = list.rows.length ? `<nav class="context-links forums" aria-label="Forums"><h2 class="menu-heading">Forums</h2>
    ${active.map(channel).join('')}
    ${history.length ? `<details${current?.closed?' open':''}><summary>Settled topics · ${history.length}</summary>
      ${history.map(channel).join('')}</details>` : ''}</nav>` : '';
  if (!current || !selected) return {nav,content:''};

  const params = [project.key,project.current,selected];
  const where = 'WHERE f.project=? AND i.project=? AND f.issue_id=?';
  const [info,seats,posts] = await db.batch([{
    sql:`SELECT i.body,i.body_v,f.first_due,f.second_due,f.round,f.conclusion,f.action_issue,f.changed,m.name AS moderator,a.name AS assignee,
        s.name AS holder,c.generation
      FROM forum_rounds f JOIN issues i ON i.id=f.issue_id JOIN agent_tags m ON m.id=f.moderator
      LEFT JOIN agent_tags a ON a.id=f.assignee
      LEFT JOIN issue_claims c ON c.issue_id=f.issue_id AND c.released_at IS NULL AND c.expires_at>unixepoch()
        AND c.incarnation=(SELECT incarnation FROM memory_store_identity WHERE singleton=1)
      LEFT JOIN agent_sessions s ON s.project=f.project AND s.actor=c.actor AND s.session_id=c.session_id
      ${where}`,params,
  },{
    sql:`SELECT a.name,s.role,s.model,s.draft IS NOT NULL AS ready,
        EXISTS(SELECT 1 FROM forum_entries e WHERE e.issue_id=s.issue_id AND e.agent=s.agent AND e.round=1) AS first,
        EXISTS(SELECT 1 FROM forum_entries e WHERE e.issue_id=s.issue_id AND e.agent=s.agent AND e.round=2) AS second
      FROM forums f JOIN issues i ON i.id=f.issue_id JOIN forum_seats s ON s.issue_id=f.issue_id
      JOIN agent_tags a ON a.id=s.agent ${where} ORDER BY a.name`,params,
  },{
    sql:`SELECT a.name,e.round,e.body,e.premise_version FROM forums f JOIN issues i ON i.id=f.issue_id
      JOIN forum_entries e ON e.issue_id=f.issue_id JOIN agent_tags a ON a.id=e.agent
      ${where} AND f.conclusion IS NOT NULL ORDER BY e.id`,params,
  }]);
  const f = info.rows[0];
  if (!f) return {nav,content:''};
  const first = seats.rows.filter(s=>s.first).length;
  const second = seats.rows.filter(s=>s.second).length;
  const state = phase({round:f.round,first,closed:f.conclusion!==null});
  const firstOpen = f.round===1;
  const live = state==='募集中' || state==='議論中';
  const progress = firstOpen ? `第1ラウンド　${first} / ${seats.rows.length}人` : `第2ラウンド　${second} / ${first}人`;
  const turn = f.generation ? `発言権　${text(f.holder || '取得中')}` : '発言権　なし（次の人が取得できます）';
  const posted = '<td class="posted">投稿済み</td>';
  const absent = '<td class="absent">欠席</td>';
  const rows = seats.rows.map(s=>`<tr>
      <th scope="row"><span class="who">${face(s.name)}${text(s.name)}</span><small>${s.role ? text(s.role)+' · '+text(s.model) : '未登録'}</small></th>
      ${s.first ? posted : firstOpen && live ? '<td>'+(s.ready?'初稿あり':'初稿待ち')+'</td>' : absent}
      ${s.second ? posted : !s.first || firstOpen ? '<td>—</td>' : live ? '<td>投稿待ち</td>' : absent}
    </tr>`).join('');
  const body = String(f.body);
  const content = `<section class="discussion">
    <div class="byline"><span class="phase">${state}${live?'　'+progress:''}</span>${issueLink(selected)}</div>
    <h1>${text(title(body))}</h1>
    <div class="byline"><span class="who">進行役　${face(f.moderator)}${text(f.moderator)}</span>${live?'<b>'+turn+'</b>':''}</div>
    ${f.conclusion!==null ? `<h2>Conclusion</h2><div class="thread"><article><p>${text(f.conclusion)}</p>
      <div class="byline"><span class="who">担当　${face(f.assignee)}${text(f.assignee)} · ${issueLink(f.action_issue)}</span>
      <span>方針・採用条件の変更　${f.changed?'あり':'なし'}</span></div></article></div>` : ''}
    <details><summary>Premises (version ${text(f.body_v)})</summary><p>${text(bodyAfterTitle(body) || body)}</p></details>
    <div class="byline"><span>第1ラウンドの締切　${when(f.first_due,zone)}</span><span>第2ラウンドの締切　${when(f.second_due,zone)}</span></div>
    <h2>Participation</h2>
    <table class="forum-grid" aria-label="Participation"><thead><tr><th scope="col">担当者・ロール・モデル</th><th scope="col">第1ラウンド</th><th scope="col">第2ラウンド</th></tr></thead><tbody>${rows}</tbody></table>
    ${f.conclusion===null ? '<p class="room-note">各自の意見は終了後にここで読めます。</p>' : ''}
    ${posts.rows.length ? `<h2>Published opinions</h2><div class="thread">${posts.rows.map(p=>`<article>
      <div class="byline"><b class="who">${face(p.name)}${text(p.name)} · 第${text(p.round)}ラウンド</b><small>前提 第${text(p.premise_version)}版</small></div><p>${text(p.body)}</p>
    </article>`).join('')}</div>` : ''}
  </section>`;
  return {nav,content};
}
