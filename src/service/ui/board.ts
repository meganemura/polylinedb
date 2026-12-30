import { grantHiring, decideJob, appoint, boardProjects, roomProject, setLanguage, teamBoard } from '../../records/index.ts';
import type { SqlExecutor } from '../../records/persistence/persistence.ts';
import { escape } from './html.ts';

const text = (v: unknown) => escape(String(v ?? ''));
const styles = `
*{box-sizing:border-box}body{margin:0;background:#101415;color:#eff4ef;font:15px/1.65 system-ui,sans-serif;overflow-wrap:anywhere}
main{max-width:1250px;margin:auto;padding:26px 4vw 64px}header,section,form,.row{display:flex;align-items:center;gap:12px;flex-wrap:wrap}
header,.row{justify-content:space-between}header{border-bottom:1px solid #364143;padding-bottom:18px}
a,strong{color:#92e1be;text-decoration:none}a:hover{text-decoration:underline}h1{font-size:clamp(24px,4vw,40px);letter-spacing:-.04em;margin:28px 0 0}
h2{font-size:18px;margin:26px 0 12px}h3,p{margin:4px 0}small,summary,section{color:#adc1be}summary{cursor:pointer}
select,button,input{max-width:100%;border:1px solid #425251;border-radius:7px;padding:7px 10px;background:#1d2729;color:inherit;font:inherit}
button{cursor:pointer;background:#b2e9d2;color:#12221c;font-weight:650}button:hover{background:white}
.grid{display:grid;grid-template-columns:minmax(0,1.6fr) minmax(0,1fr);gap:28px}
article,aside{background:#192022;border:1px solid #314042;border-radius:14px;padding:18px;margin:0 0 12px}
aside{margin-top:24px;align-self:start}aside h2{margin-top:0}.question{border-left:3px solid #ffbe74;background:#31291f;padding:10px 14px;margin-top:14px}
em{font-style:normal;color:#ffbe74}.reply{white-space:pre-wrap;padding:12px 0;border-bottom:1px solid #35403f}
ul{list-style:none;padding:0;margin:0}ul ul{margin-left:8px;padding-left:16px;border-left:1px solid #657577}
li{position:relative;padding:10px 0}li li:before{content:"";position:absolute;top:25px;left:-16px;width:12px;border-top:1px solid #657577}
.badge{background:#254239;color:#aff2ce;border-radius:5px;padding:3px 8px;font-size:13px}

.pre{white-space:pre-wrap}details{margin-top:10px}form{margin:6px 0}section{margin:8px 0 14px}section b{color:#fff}
@media(max-width:800px){.grid{grid-template-columns:1fr;gap:0}main{padding:18px}aside{margin-top:8px}}
`;

const brief = (r: Record<string,unknown>) => (r.mission ? `<p class="pre"><strong>ミッション</strong>　${text(r.mission)}</p>` : '')
  + `<p class="pre"><small>${text(r.purpose)}</small></p>`;

export async function serveBoard(request: Request, db: SqlExecutor, manage: boolean) {
  const url = new URL(request.url);
  const projects = await boardProjects(db);
  const name = url.searchParams.get('project') ?? projects[0];
  const room = name === undefined ? undefined : await roomProject(db,name);
  const project = room?.key;
  const current = room?.current;
  if (current !== undefined && !projects.includes(current)) return new Response('Unknown project',{status:404});
  const action = '/ui/board?project='+encodeURIComponent(current ?? '');
  if (request.method === 'POST') {
    if (!manage || !project || request.headers.get('origin') !== url.origin) return new Response(null,{status:403});
    if (!request.headers.get('content-type')?.startsWith('application/x-www-form-urlencoded')) return new Response(null,{status:415});
    const form = new URLSearchParams(await request.text());
    if (form.has('job') && ['approve','reject'].includes(form.get('decision') ?? '')) {
      await decideJob(db,project,null,Number(form.get('job')),form.get('decision')==='approve');
    } else if (form.has('hiring')) {
      await grantHiring(db,project,form.get('role') ?? '',Number(form.get('joined')),form.get('hiring')==='grant');
    } else if (form.has('language')) await setLanguage(db,project,form.get('language')!);
    else await appoint(db,project,null,form.get('role') ?? '',form.get('member') ?? '');
    return new Response(null,{status:303,headers:{location:action,'cache-control':'no-store'}});
  }
  if (request.method !== 'GET') return new Response(null,{status:405});
  const board = project ? await teamBoard(db,project) : null;
  const { agents, roles, members, comments, language, jobs } = board ?? {jobs:[],agents:[],roles:[],members:[],comments:[],language:'ja'};
  const openings = jobs.map(job => `<article>
    <div class="row"><b>${text(job.role)} · ${job.kind==='role'?'新設':'増員'}</b>
    <span class="badge">${job.state==='open'?'募集中':'承認待ち'}</span></div>
    <small>提案者 ${text(job.proposer)} · 優先度 ${text(job.priority)} · ${text(job.parent ?? '最上位')}</small>
    ${brief(job)}
    ${manage && job.state==='pending' ? `<form method="post" action="${action}">
      <input type="hidden" name="job" value="${text(job.id)}">
      <button name="decision" value="approve">募集を開始</button>
      <button name="decision" value="reject">見送る</button></form>` : ''}</article>`).join('');
  function tree(parent: unknown): string {
    const children = roles.filter(r => r.parent === parent);
    if (!children.length) return '';
    return '<ul>'+children.map(r => {
      const group = members.filter(m => m.role === r.role);
      const control = manage && group.length > 1 ? `<details><summary>リーダーを変更</summary>
      <form method="post" action="${action}"><input type="hidden" name="role" value="${text(r.role)}">
      <select name="member" aria-label="次のリーダー">${group.filter(m=>m.name!==r.leader).map(m=>`<option>${text(m.name)}</option>`).join('')}</select>
      <button>変更する</button></form></details>` : '';
      return `<li><b>${text(r.role)}</b> · ${group.length}人${brief(r)}
      ${r.leader ? `<span class="badge">★ ${text(r.leader)}</span> ${group.filter(m=>m.name!==r.leader).map(m=>text(m.name)).join(' · ')}` : '参加者募集中'}
      ${manage && r.joined ? `<form method="post" action="${action}">
        <input type="hidden" name="role" value="${text(r.role)}">
        <input type="hidden" name="joined" value="${text(r.joined)}">
        <button name="hiring" value="${r.hiring?'revoke':'grant'}">${r.hiring?'採用権を取り消す':'採用権を委任'}</button>
        </form>` : r.hiring ? '<small> 採用権あり</small>' : ''}
      ${control}${tree(r.role)}</li>`;
    }).join('')+'</ul>';
  }
  const cards = agents.map(a => {
    const replies = comments.filter(c=>c.topic===a.topic).reverse();
    const jobs = members.filter(m=>m.name===a.name).map(m=>text(m.role)).join(' / ');
    const seen = a.last_check ? new Date(Number(a.last_check)).toISOString().slice(0,16).replace('T',' ')+' UTC' : '未確認';
    return `<article><div class="row"><h3>${text(a.name)} <small>· ${text(a.kind)}</small></h3>
    ${a.blocker ? '<em>相談中</em>' : ''}</div>
    <small>${jobs} ${text(a.status)} · 最終確認 ${seen}</small>
    <p><strong>取り組み中</strong>　${text(a.task ?? a.goal ?? '未共有')}</p>
    ${a.blocker ? `<div class="question"><em>困っていること</em><p>${text(a.blocker)}</p></div>
    ${replies.map(c=>`<div class="reply"><strong>${text(c.writer)}</strong>　${text(c.body)}</div>`).join('')}
    <small>${replies.length} 件のコメント · エージェントは team_board から help_comment で返信</small>` : ''}</article>`;
  }).join('');
  const html = `<!doctype html><html lang="ja"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <title>チームボード · pd</title><style>${styles}</style><main>
  <header><a href="/ui/agents">← pd / Agents</a>${current ? `<form><select name="project" aria-label="プロジェクト">${projects.map(p=>`<option${p===current?' selected':''}>${text(p)}</option>`).join('')}</select><button>表示</button></form>` : ''}</header>
  <h1>チームボード</h1><section><b>${agents.length}</b> エージェント　<em>${agents.filter(a=>a.blocker).length} 件の相談</em>　<b>${roles.length}</b> ロール</section>
  <div class="grid"><div>${openings ? '<h2>ロールの提案と募集</h2>'+openings : ''}<h2>進行中のタスクと相談</h2>${cards || 'agent_register で最初のメンバーを登録してください。'}</div>
  <aside><h2>チーム構成</h2><small>★ リーダー · 最初の参加者が担当</small>${tree(null) || '<p>ロールはまだありません。</p>'}
  <hr><p>チャット言語 · ${language==='ja'?'日本語':text(language)}</p>
  ${manage && current ? `<form method="post" action="${action}"><input aria-label="言語コード" name="language" size="8" maxlength="35" value="${text(language)}"><button>保存</button></form><small>日本語 ja ／ 英語 en</small>` : ''}</aside></div></main></html>`;
  return new Response(html,{headers:{'content-type':'text/html;charset=utf-8','cache-control':'no-store',
    'content-security-policy':"default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'"}});
}
