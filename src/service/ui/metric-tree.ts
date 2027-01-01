/**
 * The metrics as a tree: headings from the goal down, each metric at its end, and under a value what the missing part
 * consists of. Counts add up inside one metric only. A hoped-for effect of one metric on another is shown as a hope,
 * beside the two lines that can confirm it, and no number ever moves up the tree.
 */
import type { Cause, Followed, Standing } from '../../records/index.ts';
import { escape } from './html.ts';

type Node = { heads: Map<string,Node>; metrics: Followed[] };
const count = (value: number) => value.toLocaleString('en-US');
/** Where a link to this metric lands. Names are free text, so the place in the project's list names it. */
export const metricId = (metrics: readonly Followed[], name: string) => `metric-${metrics.findIndex(metric => metric.name === name)}`;

/** Metrics that have a place in the tree. The others stay in the plain list. */
export const placed = (metric: Followed) => !!metric.path?.length;

// A breakdown can have a dozen causes. The question is where to begin, so the small ones wait behind a line.
const shown = 5;

/** What a value still misses, by cause. Only the largest has a colour, so the eye lands on where to begin. */
export function causeBars(standing: Standing, expected: boolean): string {
  const {causes,value} = standing;
  if (!causes) return expected && value !== null ? '<p class="causes-none">内訳は未計測</p>' : '';
  const total = causes.reduce((sum,cause) => sum+cause.count,0);
  if (!total) return '<p class="causes-none">届いていない分はありません</p>';
  const most = Math.max(...causes.map(cause => cause.count));
  const row = ({name,count:of,freed}: Cause) => {
    const share = of/total*100, percent = of && share<1 ? '1%未満' : Math.round(share)+'%';
    return `<li${of === most ? ' class="most"' : ''}><span>${escape(name)}</span><svg aria-hidden="true" preserveAspectRatio="none" viewBox="0 0 100 10"><rect class="track" width="100" height="10"/><rect class="fill" width="${share.toFixed(2)}" height="10"/></svg>
      <b>${count(of)}件 <i>${percent}</i></b>${freed === undefined ? '' : `<small>これだけ直すと ${count(freed)}件改善</small>`}</li>`;
  };
  const sorted = [...causes].sort((a,b) => b.count-a.count), first = sorted.length > shown+1 ? shown : sorted.length, rest = sorted.slice(first);
  return `<div class="breakdown"><ul class="causes" aria-label="届いていない分の内訳 ${count(total)}件">${sorted.slice(0,first).map(row).join('')}</ul>${
    rest.length ? `<details><summary>ほかの原因 ${rest.length}種類、${count(rest.reduce((sum,cause) => sum+cause.count,0))}件</summary><ul class="causes">${rest.map(row).join('')}</ul></details>` : ''}</div>`;
}

// What is left over in one breakdown has nothing to do with what is left over in another.
const leftover = /^(そのほか|その他|others?)$/i;

/** The causes more than one metric names. Repairing one of them may move several numbers, and only these are worth the headline. */
export function sharedCauses(metrics: readonly Followed[]): string {
  const found = new Map<string,{metric:Followed;subjects:Standing[]}[]>();
  for (const metric of metrics) for (const name of new Set(metric.subjects.flatMap(standing => standing.causes?.filter(cause => cause.count).map(cause => cause.name) ?? []))) {
    found.set(name,[...found.get(name) ?? [],{metric,subjects:metric.subjects}]);
  }
  const rows = [...found].filter(([name,places]) => places.length > 1 && !leftover.test(name)).map(([name,places]) => `<li><b>${escape(name)}</b> ${places.map(({metric,subjects}) =>
    `<a href="#${metricId(metrics,metric.name)}">${escape(metric.name)}</a>（${subjects.flatMap(standing => {
      const cause = standing.causes?.find(one => one.name === name);
      return cause?.count ? [`${standing.subject ? escape(standing.subject)+' ' : ''}${count(cause.count)}件`] : [];
    }).join('、')}）`).join('、')}</li>`);
  return rows.length ? `<div class="shared"><h3>いくつかの指標に共通する原因</h3><ul>${rows.join('')}</ul></div>` : '';
}

/** What a metric hopes to gain from others, with both lines of the same subject to hold the hope to. */
export function hopes(metric: Followed, metrics: readonly Followed[], line: (standing: Standing, label: string) => string): string {
  const others = (metric.hypotheses ?? []).flatMap(name => metrics.find(one => one.name === name) ?? []);
  if (!others.length) return '';
  const pairs = others.flatMap(other => metric.subjects.flatMap(standing => {
    const match = other.subjects.find(one => one.subject === standing.subject);
    if (!match) return [];
    const drawn = (one: Followed, at: Standing) => `<span><small>${escape(one.name)}</small>${line(at,`${one.name} ${at.subject}`.trim()+' の推移') || '<small>まだ1回分より多くありません</small>'}</span>`;
    return [`<li><b>${escape(standing.subject || '全体')}</b>${drawn(other,match)}${drawn(metric,standing)}</li>`];
  }));
  return `<div class="hopes"><p><span class="hope">見込み</span> ${others.map(other => `<a href="#${metricId(metrics,other.name)}">${escape(other.name)}</a>`).join('、')}がよくなると、これもよくなるはず</p>${
    pairs.length ? `<details><summary>推移を並べて確かめる</summary><ul>${pairs.join('')}</ul></details>` : ''}</div>`;
}

/** card draws one metric, the same way the plain list does. */
export function metricTree(metrics: readonly Followed[], card: (metric: Followed) => string): string {
  const empty = (): Node => ({heads:new Map(),metrics:[]}), root = empty();
  for (const metric of metrics.filter(placed)) {
    let at = root;
    for (const head of metric.path!) {
      if (!at.heads.has(head)) at.heads.set(head,empty());
      at = at.heads.get(head)!;
    }
    at.metrics.push(metric);
  }
  const draw = (node: Node): string => node.metrics.map(card).join('')+[...node.heads].map(([head,below]) => `<li class="head"><h3>${escape(head)}</h3><ul>${draw(below)}</ul></li>`).join('');
  return root.heads.size ? `<ul class="metric-tree">${draw(root)}</ul>` : '';
}

export const metricTreeStyles = `
.metric-tree,.metric-tree ul{list-style:none;margin:0;padding:0}
.metric-tree h3{margin:0;font-size:16px}.metric-tree>.head>h3{font-size:19px}
.metric-tree .head{margin-top:14px}.metric-tree .head>ul{margin:8px 0 0 5px;padding-left:16px;border-left:2px solid var(--hair)}
.metric-tree .head>ul>li:not(.head){padding:12px 16px;border:1px solid var(--hair);border-radius:12px;background:var(--surface)}
.metric-tree .head>ul>li+li{margin-top:10px}.metric-tree .head>ul>li+.head{margin-top:18px}
.standings li:target{border-color:var(--you)}
.standing-row .breakdown,.standing-row .causes-none{grid-column:1/-1}.breakdown details{margin:0 0 8px}.breakdown summary{font-size:13px;color:var(--ink2);cursor:pointer}
.standings .causes{display:grid;gap:5px;margin:4px 0 8px;font-size:14px}
.causes li{display:grid;grid-template-columns:minmax(0,13em) minmax(60px,1fr) 8em minmax(0,11em);gap:2px 12px;align-items:center}
.causes span{overflow-wrap:anywhere}.causes b{text-align:right;font-variant-numeric:tabular-nums;font-weight:600}.causes i{display:inline-block;min-width:3em;font-style:normal;font-weight:400;color:var(--ink2);font-size:13px}.causes small{color:var(--ink2);font-size:13px}
.causes svg{display:block;width:100%;height:8px;border-radius:4px}.causes .track{fill:var(--hair)}.causes .fill{fill:var(--edge)}
.causes .most .fill{fill:var(--you)}.causes .most span,.causes .most b{font-weight:700}
.standings .causes-none{margin:0;font-size:13px;color:var(--ink2)}
.shared{margin:12px 0;padding:12px 16px;border-radius:12px;background:var(--you-wash)}.shared h3{margin:0 0 4px;font-size:15px}.shared ul{margin:0;padding:0;list-style:none;font-size:14px}.shared li{margin-top:4px;overflow-wrap:anywhere}
.hopes{margin-top:6px;font-size:14px}.hopes p{margin:0}.hopes .hope{padding:1px 8px;border:1px dashed var(--edge);border-radius:9px;font-size:13px}
.hopes details{margin:4px 0 0}.hopes summary{font-size:13px;color:var(--ink2);cursor:pointer}.hopes li{display:flex;flex-wrap:wrap;gap:6px 24px;align-items:end;padding:8px 0}.hopes li>b{flex-basis:100%}.hopes li>span{display:grid}
@media(max-width:720px){.metric-tree .head>ul{margin-left:2px;padding-left:9px}.metric-tree .head>ul>li:not(.head){padding:10px 12px}
.causes li{grid-template-columns:minmax(0,1fr) auto}.causes svg{grid-column:1/-1;grid-row:2}.causes small{grid-column:1/-1}}
`;
