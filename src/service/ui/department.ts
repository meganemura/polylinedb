/** What a department page adds from the records: its metrics, its issues in order, and the presses that change them. */
import { assignIssues, departmentIssueIds, floorNow, followedMetrics, mergedPullCounts, offeredIssues, projectIssues, raiseIssue, setTarget, PolylinedbError } from '../../records/index.ts';
import type { SqlExecutor } from '../../records/persistence/persistence.ts';
import { escape, projectHref, title } from './html.ts';
import { floorDrawings, floorStyles, lane, laneHead } from './floor.ts';
import type { visualBoard } from './roster.ts';
import { mergedBlock, mergedStyles } from './merged.ts';
import { sharedCauses } from './metric-detail.ts';
import { standingsBlock, standingsStyles } from './standings.ts';

const shown = 20;
// The store has one sign-in for the owner and the agents, so a press is recorded as what it is: one on the screen.
const onScreen = '画面';

/** Carries out one press and returns false when the form is none of these. */
export async function departmentPress(db: SqlExecutor, project: string, current: string, form: URLSearchParams, now = Date.now()): Promise<boolean> {
  const role = form.get('role') ?? '';
  if (form.has('target')) {
    const entered = (form.get('value') ?? '').trim(), due = form.get('due') ?? '';
    const value = entered === '' ? undefined : Number(entered);
    const ends = due ? Date.parse(due+'T23:59:59+09:00') : undefined;
    if ((value !== undefined && !Number.isFinite(value)) || (ends !== undefined && !Number.isFinite(ends))) throw new PolylinedbError('invalid_input','目標は数字で、期限は日付で入れてください。');
    await setTarget(db,project,onScreen,{metric:form.get('target')!,subject:form.get('subject') ?? '',value,due:ends,owner_words:'画面で保存',approved_at:now},now);
    return true;
  }
  if (form.has('raise')) { await raiseIssue(db,project,onScreen,role,form.get('raise')!,form.get('above') ?? '',now); return true; }
  if (form.has('assign') || form.has('unassign')) {
    const issue = (form.get('assign') ?? form.get('unassign')!).trim().toLowerCase();
    if (!/^[a-z][a-z0-9]{0,15}-[0-9.]{1,40}$/.test(issue)) throw new PolylinedbError('invalid_input','チケットの番号を入れてください。例 sigfactory-12');
    await assignIssues(db,project,current,onScreen,[issue],form.has('assign') ? role : undefined,now);
    return true;
  }
  return false;
}

/** Empty where the tables are missing, so a Worker that runs before its tables shows the page of before. */
export async function departmentSections(db: SqlExecutor, view: { project: string; current: string; role: string; manage: boolean; action: string; zone?: string; board: Awaited<ReturnType<typeof visualBoard>> | null; order?: readonly string[] }): Promise<string> {
  const {project,current,role,manage,action,zone,board,order} = view;
  // Only the top department gets an order: what belongs to the whole project stands on its page.
  const [ids,metrics,floor,held,merged] = await Promise.all([departmentIssueIds(db,project,role),followedMetrics(db,project),floorNow(db,project,current),
    manage ? offeredIssues(db,project,current,role).catch(() => []) : [],
    order ? mergedPullCounts(db,project) : undefined]);
  if (!ids || !metrics) return '';
  const shared = order ? sharedCauses(metrics,'/ui/today?project='+encodeURIComponent(current)) : '';
  const rows = ids.length ? await projectIssues(db,null,current,shown+1,{},ids) : [];
  const press = (fields: Record<string,string>, label: string, name: string) => `<form method="post" action="${action}"><input type="hidden" name="role" value="${escape(role)}">${
    Object.entries(fields).map(([key,value]) => `<input type="hidden" name="${key}" value="${escape(value)}">`).join('')}<button aria-label="${escape(name)}">${label}</button></form>`;
  const list = rows.slice(0,shown).map(({issue,claim,openBlockers},index) => {
    const before = rows[index-1]?.issue;
    const state = claim.state === 'active' ? '作業中 · '+(claim.agentLabel ?? claim.actor) : openBlockers ? `ブロック中 · ${openBlockers}件` : issue.status === 'deferred' ? '保留中' : issue.status === 'in_progress' ? '停止中' : '未着手';
    return `<li><span class="level">P${issue.priority}</span><a href="/ui/i/${encodeURIComponent(issue.id)}">${escape(title(issue.body))}</a>
      <small>${escape(state)}</small><span class="moves">${manage && before && before.priority === issue.priority ? press({raise:issue.id,above:before.id},'↑','上へ') : ''}${manage ? press({unassign:issue.id},'外す','この部署から外す') : ''}</span></li>`;
  }).join('');
  const offered = held.map(row => `<li><span class="level"></span><a href="/ui/i/${encodeURIComponent(String(row.id))}">${escape(title(String(row.body)))}</a>
    <small>${escape(row.held_by ? '作業中 · '+String(row.held_by) : '前の部署 · '+String(row.former))}</small><span class="moves">${press({assign:String(row.id)},'入れる','この部署に入れる')}</span></li>`).join('');
  return `${standingsBlock(metrics.filter(metric => metric.departments.some(department => department.role === role)),{zone,now:Date.now(),action,manage,department:role,top:!!order})}
    ${order ? `${shared ? `<div class="standings">${shared}</div>` : ''}${mergedBlock(merged,{week:true,order,zone,href:name => action+'&amp;dept='+encodeURIComponent(name)})}` : ''}
    ${floor ? floorDrawings+`<div class="floor" lang="ja">${laneHead(true)}${lane(floor.boxes.filter(box => box.department === role),{project:current,department:role,named:false,board,now:Date.now(),releases:floor.releases})}</div>` : ''}
    <div class="department-issues" id="issues"><h2>Issues</h2>
    ${list ? `<ol>${list}</ol><p><small>優先度の順です。同じ優先度の中は、リーダーが決めた順です。</small> <a href="${escape(projectHref(null,current))}?view=list&amp;department=${encodeURIComponent(role)}">${rows.length>shown ? 'すべて見る' : '絞り込む'}</a></p>` : '<p>この部署のチケットはまだありません。</p>'}
    ${offered ? `<h3>この部署に入れる候補</h3><ul>${offered}</ul>` : ''}
    ${manage ? `<details><summary>チケットを入れる</summary><form method="post" action="${action}"><input type="hidden" name="role" value="${escape(role)}">
      <label>チケットの番号 <input name="assign" maxlength="60" required autocapitalize="none" autocomplete="off"></label><button>この部署に入れる</button></form></details>` : ''}</div>`;
}

export const departmentStyles = standingsStyles+mergedStyles+floorStyles+`
.department-issues{margin:18px 0}
.department-issues ol,.department-issues ul{list-style:none;margin:0;padding:0;border:1px solid var(--hair);border-radius:12px}
.department-issues li{display:grid;grid-template-columns:2em minmax(0,1fr) auto auto;gap:2px 10px;align-items:center;padding:8px 12px}.department-issues li+li{border-top:1px solid var(--hair)}
.department-issues .level{color:var(--ink2);font-size:13px}.department-issues .moves{display:flex;gap:6px}.department-issues .moves form{margin:0}
.department-issues .moves button{padding:2px 10px;min-height:32px;background:transparent;color:var(--ink);border-color:var(--edge);font-weight:400}.department-issues .moves button:hover{border-color:var(--ink)}.department-issues a{overflow-wrap:anywhere}
@media(max-width:720px){.department-issues li{grid-template-columns:2em minmax(0,1fr) auto}.department-issues li small{grid-column:2;grid-row:2}.department-issues .moves{grid-column:3;grid-row:1/3}}
`;
