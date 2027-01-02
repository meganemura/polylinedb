/**
 * All metrics of the goal in one table: a metric to a row, an app to a column, and how far each value is from its
 * target without opening anything. A row opens onto its details. Nothing is added up over rows or columns.
 */
import type { Followed, Standing } from '../../records/index.ts';
import { escape } from './html.ts';
import { amount, metricId, targetWords, words } from './metric-detail.ts';

const most = 3;
/** The apps that get a column: those most metrics measure. The others wait inside the rows, so no column is nearly empty. */
function columns(metrics: readonly Followed[]): string[] {
  const apps = new Map<string,{times:number;size:number}>();
  for (const {subjects} of metrics) for (const {subject,denominator} of subjects) if (subject) {
    const {times,size} = apps.get(subject) ?? {times:0,size:0};
    apps.set(subject,{times:times+1,size:Math.max(size,denominator ?? 0)});
  }
  const named = metrics.filter(metric => metric.subjects.some(standing => standing.subject)).length;
  // The smaller app comes first. Its size changes less than any value, so columns do not trade places.
  const all = [...apps].sort(([a,x],[b,y]) => y.times-x.times || x.size-y.size || (a < b ? -1 : 1));
  const common = all.filter(([,{times}]) => times*2 > named);
  return (common.length ? common : all).slice(0,most).map(([name]) => name);
}

const kinds = ['result','leading','guard'];
const settled = ['missed','undecided','failed','unmeasured','no_target','met'];
/**
 * The order follows from what is registered: shares to raise, then counts to lower, then observations. Within these a
 * metric that hopes to gain from others stands above them, results stand above guards, and open ones above met ones.
 */
function inOrder(metrics: readonly Followed[]): Followed[] {
  const rank = ({direction,hypotheses,departments,subjects}: Followed) => [
    ['up','down','neutral'].indexOf(direction),
    ...departments.length ? [Math.min(...departments.map(({kind}) => (kinds.indexOf(kind)+kinds.length+1) % (kinds.length+1)))] : [kinds.length],
    hypotheses?.length ? 0 : 1,
    Math.min(...subjects.map(({state}) => settled.indexOf(state))),
  ];
  return metrics.map(metric => ({metric,rank:rank(metric)}))
    .sort((a,b) => a.rank.map((value,i) => value-b.rank[i]!).find(Boolean) ?? 0).map(({metric}) => metric);
}

/** A share has an end, so a bar can show it. One to keep low gets a scale of twice its target, where 0.6% of 100 would be no bar at all. */
function bar({unit,direction}: Followed, {value,target,state}: Standing): string {
  if (unit !== '%' || value === null || (direction === 'down' && !target)) return '';
  const end = direction === 'down' ? Math.max(target!.value*2,value) || 1 : 100;
  const at = (amount: number) => Math.min(100,Math.max(0,amount/end*100)).toFixed(2);
  // A mark at the very end would be cut in half by the round corner.
  const mark = target && Math.min(99,Math.max(1,Number(at(target.value))));
  return `<svg${state === 'met' ? ' class="met"' : ''} aria-hidden="true" preserveAspectRatio="none" viewBox="0 0 100 10"><rect class="track" width="100" height="10"/><rect class="fill" width="${at(value)}" height="10"/>${
    target ? `<line class="goal" x1="${mark}" x2="${mark}" y1="0" y2="10"/>` : ''}</svg>`;
}

const rounded = (distance: number) => Number(distance >= 1 ? distance.toFixed(1) : distance.toPrecision(2));

function cell(metric: Followed, standing: Standing | undefined, app: string): string {
  const name = app && `<small class="app">${escape(app)}</small>`;
  // An app the metric was never registered for has nothing left open.
  if (!standing) return `<span class="cell">${name}<strong class="none">—</strong></span>`;
  // What nobody could measure is not zero and not a failure.
  if (standing.value === null) return `<span class="cell">${name}<strong class="none">未確定</strong></span>`;
  const {state,value,distance,stale} = standing, [sign,word] = words[state];
  const say = metric.direction === 'neutral' ? '' : state === 'missed' ? `${sign} あと ${amount(rounded(distance!),metric.unit === '%' ? 'pt' : metric.unit)}`
    : state === 'no_target' ? metric.subjects.some(other => other.target) ? word : '' : `${sign} ${word}`;
  return `<span class="cell">${name}<strong>${amount(value,metric.unit)}</strong>${bar(metric,standing)}${say || stale ? '<small>' : ''}${say}${stale ? `${say && ' · '}<em class="old">古い値</em>` : ''}${say || stale ? '</small>' : ''}</span>`;
}

/** detail draws what a row opens onto: every app, its causes, its past values, and where they come from. */
export function metricTable(metrics: readonly Followed[], zone: string | undefined, detail: (metric: Followed) => string): string {
  const apps = columns(metrics), places = apps.length || 1;
  // The details list the apps in the order of the columns.
  const place = ({subject}: Standing) => (apps.indexOf(subject)+apps.length+1) % (apps.length+1);
  const rows = inOrder(metrics).map(metric => {
    const whole = metric.subjects.find(standing => !standing.subject);
    // A value for the whole project belongs to no app's column.
    const only = !metric.subjects.some(standing => standing.subject);
    const others = metric.subjects.filter(({subject}) => subject && !apps.includes(subject)).length;
    const cells = only ? `<span class="whole">${cell(metric,whole,apps.length ? '全体' : '')}</span>`
      : apps.map(app => cell(metric,metric.subjects.find(standing => standing.subject === app),app)).join('');
    const more = [!only && whole ? '全体' : '',others ? `ほか${others}アプリ` : ''].filter(Boolean).join('、');
    return `<li id="${metricId(metrics,metric.name)}"><details><summary><span class="what"><b>${escape(metric.name)}</b><small>${targetWords(metric,zone)}${more ? ` <span class="more">· ${more}</span>` : ''}</small></span>${cells}</summary>
      <div class="detail">${detail({...metric,subjects:[...metric.subjects].sort((a,b) => place(a)-place(b))})}</div></details></li>`;
  }).join('');
  return `<div class="metric-table cols-${places}">${apps.length ? `<div class="apps" aria-hidden="true"><span></span>${apps.map(app => `<span>${escape(app)}</span>`).join('')}</div>` : ''}<ul>${rows}</ul></div>`;
}

export const metricTableStyles = `
.metric-table{border:1px solid var(--hair);border-radius:12px;background:var(--surface);overflow:hidden;margin:10px 0 16px}
.metric-table>ul>li+li{border-top:1px solid var(--hair)}.metric-table>ul>li:target{background:var(--you-wash)}
.metric-table .apps,.metric-table>ul>li>details>summary{display:grid;gap:4px 22px;padding:11px 40px 11px 16px}
.cols-1 .apps,.cols-1>ul>li>details>summary{grid-template-columns:minmax(0,1.3fr) minmax(0,2fr)}
.cols-2 .apps,.cols-2>ul>li>details>summary{grid-template-columns:minmax(0,1.3fr) repeat(2,minmax(0,1fr))}
.cols-3 .apps,.cols-3>ul>li>details>summary{grid-template-columns:minmax(0,1.3fr) repeat(3,minmax(0,1fr))}
.metric-table .apps{padding-block:8px;border-bottom:1px solid var(--hair);background:var(--bg);color:var(--ink2);font-size:13px;font-weight:700}
.metric-table>ul>li>details>summary{position:relative;align-items:start;cursor:pointer;list-style:none}.metric-table>ul>li>details>summary::-webkit-details-marker{display:none}
.metric-table>ul>li>details>summary:after{content:"";position:absolute;right:18px;top:20px;width:7px;height:7px;border:solid var(--ink2);border-width:0 2px 2px 0;transform:rotate(45deg)}
.metric-table>ul>li>details[open]>summary:after{transform:rotate(-135deg);top:24px}.metric-table>ul>li>details>summary:hover{background:var(--bg)}
.metric-table .what,.metric-table .cell{display:grid;gap:3px;align-content:start;min-width:0;overflow-wrap:anywhere}.metric-table .what b{font-size:16px}
.metric-table .more{white-space:nowrap}.metric-table .what small,.metric-table .cell small{color:var(--ink2);font-size:13px}.metric-table .app{display:none}.metric-table .whole{grid-column:2/-1}.metric-table .whole .app{display:block}
.metric-table .cell strong{font-size:18px;line-height:1.3;color:var(--ink);font-variant-numeric:tabular-nums}.metric-table .cell strong.none{color:var(--ink2);font-weight:400;font-size:15px}
.metric-table .cell svg{display:block;width:100%;height:8px;border-radius:4px}.metric-table .track{fill:var(--hair)}.metric-table .cell .fill{fill:var(--you)}.metric-table .cell .met .fill{fill:var(--agents)}
.metric-table .goal{stroke:var(--ink);stroke-width:2;vector-effect:non-scaling-stroke}.metric-table .old{font-style:normal;color:var(--stuck,#a15c00)}
.metric-table .detail{padding:4px 16px 14px;border-top:1px dashed var(--hair)}
@media(max-width:720px){.metric-table>.apps{display:none}.metric-table>ul>li>details>summary{gap:5px 16px;padding:10px 12px}
.cols-1>ul>li>details>summary{grid-template-columns:minmax(0,1fr)}.cols-2>ul>li>details>summary{grid-template-columns:repeat(2,minmax(0,1fr))}.cols-3>ul>li>details>summary{grid-template-columns:repeat(3,minmax(0,1fr))}
.metric-table .what{grid-column:1/-1;padding-right:26px;display:flex;flex-wrap:wrap;gap:2px 10px;align-items:baseline}.metric-table .what>*{max-width:100%}.metric-table .whole{grid-column:1/-1}.metric-table .app{display:block}
.metric-table .cell{gap:2px}.metric-table .detail{padding:4px 12px 12px}.metric-table>ul>li>details>summary:after{top:14px}.metric-table>ul>li>details[open]>summary:after{top:18px}}
`;
