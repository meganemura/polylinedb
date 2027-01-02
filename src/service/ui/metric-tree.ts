/**
 * The goal, its metrics and their causes as one tree, all of it in sight: an app to a column, a box to a metric or a
 * cause. A metric opens onto its details. Nothing is added up over metrics, so the goal and the causes have no light.
 */
import type { Cause, Followed, Standing } from '../../records/index.ts';
import { escape, fullTime } from './html.ts';
import { amount, light, lights, metricId, targetWords } from './metric-detail.ts';

const most = 3;
/** The apps that get a column: those most metrics measure. The others wait inside the boxes, so no column is nearly empty. */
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
function bar({unit,direction}: Followed, {value,target}: Standing): string {
  if (unit !== '%' || value === null || (direction === 'down' && !target)) return '';
  const end = direction === 'down' ? Math.max(target!.value*2,value) || 1 : 100;
  const at = (amount: number) => Math.min(100,Math.max(0,amount/end*100)).toFixed(2);
  // A mark at the very end would be cut in half by the round corner.
  const mark = target && Math.min(99,Math.max(1,Number(at(target.value))));
  return `<svg aria-hidden="true" preserveAspectRatio="none" viewBox="0 0 100 10"><rect class="track" width="100" height="10"/><rect class="fill" width="${at(value)}" height="10"/>${
    target ? `<line class="goal" x1="${mark}" x2="${mark}" y1="0" y2="10"/>` : ''}</svg>`;
}

const rounded = (distance: number) => Number(distance >= 1 ? distance.toFixed(1) : distance.toPrecision(2));

function cell(metric: Followed, standing: Standing | undefined, app: string): string {
  const name = app && `<small class="app">${escape(app)}</small>`;
  // An app the metric was never registered for has nothing left open.
  if (!standing) return `<span class="cell">${name}<strong class="none">—</strong></span>`;
  // What nobody could measure is not zero and not a failure.
  if (standing.value === null) return `<span class="cell grey">${name}<strong class="none"><i aria-hidden="true">${lights.grey[0]}</i> 未確定</strong></span>`;
  const {value,distance,stale} = standing, color = light(metric,standing), [sign,word] = lights[color];
  // A metric that only observes has no target to be near to, so it has no light.
  const seen = metric.direction === 'neutral';
  const say = [seen || color === 'grey' ? '' : word+(color !== 'green' && distance ? ` · あと ${amount(rounded(distance),metric.unit === '%' ? 'pt' : metric.unit)}` : ''),
    stale ? '<em class="old">古い値</em>' : ''].filter(Boolean).join(' · ');
  return `<span class="cell${seen ? '' : ' '+color}">${name}<strong>${seen ? '' : `<i aria-hidden="true">${sign}</i> `}${amount(value,metric.unit)}</strong>${bar(metric,standing)}${say && `<small>${say}</small>`}</span>`;
}

/**
 * Where a metric stands. A heading of its path that names a cause of another metric puts it under that cause. Else it
 * stands under the first metric that hopes to gain from it, and else under the goal. It has one place, and no circle.
 */
function parents(metrics: readonly Followed[], causes: (metric: Followed) => ReadonlySet<string>): Map<Followed,{metric:Followed;cause:string|null}> {
  const placed = new Map<Followed,{metric:Followed;cause:string|null}>();
  const below = (metric: Followed | undefined, top: Followed): boolean => !!metric && (metric === top || below(placed.get(metric)?.metric,top));
  for (const metric of metrics) {
    const others = metrics.filter(other => other !== metric && !below(other,metric)), hoping = others.filter(other => other.hypotheses?.includes(metric.name));
    const found = [...hoping,...others].flatMap(other => {
      const cause = metric.path?.find(heading => causes(other).has(heading));
      return cause === undefined ? [] : [{metric:other,cause}];
    })[0] ?? (hoping[0] && {metric:hoping[0],cause:null});
    if (found) placed.set(metric,found);
  }
  return placed;
}

// The question is where to begin. The small causes are one box, and a metric's details list each of them.
const large = 3;
const count = (value: number) => value.toLocaleString('en-US')+'件';

/** detail draws what a metric opens onto: every app, its causes, its past values, and where they come from. */
export function metricTree(metrics: readonly Followed[], goal: string, zone: string | undefined, detail: (metric: Followed) => string): string {
  const apps = columns(metrics), places = apps.length || 1, sorted = inOrder(metrics);
  // The details list the apps in the order of the columns.
  const place = ({subject}: Standing) => (apps.indexOf(subject)+apps.length+1) % (apps.length+1);
  /** What the columns show of a metric. A value for the whole project belongs to no app's column. */
  const shown = ({subjects}: Followed): { app: string; standing: Standing | undefined }[] => subjects.some(standing => standing.subject)
    ? apps.map(app => ({app,standing:subjects.find(standing => standing.subject === app)})) : [{app:apps.length ? '全体' : '',standing:subjects[0]}];
  const split = (standing: Standing | undefined): Cause[] | undefined => standing?.causes ?? standing?.earlier?.causes;
  const named = new Map(sorted.map(metric => [metric,new Set(shown(metric).flatMap(({standing}) => split(standing)?.map(cause => cause.name) ?? []))]));
  const home = parents(sorted,metric => named.get(metric)!);
  const children = (metric: Followed | null, cause: string | null) => sorted.filter(one => metric ? home.get(one)?.metric === metric && home.get(one)!.cause === cause : !home.has(one));
  const cells = (metric: Followed, list: string[]) => shown(metric).length === 1 && !metric.subjects.some(standing => standing.subject) ? `<span class="whole">${list[0]}</span>` : list.join('');

  function causes(metric: Followed): string {
    const at = shown(metric).map(({app,standing}) => ({app,list:split(standing)}));
    const size = (name: string) => at.reduce((sum,{list}) => sum+(list?.find(cause => cause.name === name)?.count ?? 0),0);
    const names = [...named.get(metric)!].filter(name => size(name) || children(metric,name).length).sort((a,b) => size(b)-size(a));
    // A cause that leads on to a metric stays in sight whatever its size. A single one left over needs no box to hide in.
    const first = names.filter((name,i) => i < large || children(metric,name).length), rest = names.filter(name => !first.includes(name));
    if (rest.length === 1) first.push(...rest.splice(0));
    const box = (title: string, members: readonly string[], most: boolean, below: string) => `<li><div class="box cause${most ? ' most' : ''}"><span class="what"><b>${title}</b>${
      most ? '<small>いちばん多い原因</small>' : ''}</span>${cells(metric,at.map(({app,list}) => {
      const mine = list?.filter(cause => members.includes(cause.name)).reduce((sum,cause) => sum+cause.count,0) ?? 0;
      const all = list?.reduce((sum,cause) => sum+cause.count,0) ?? 0, share = mine/all*100;
      return `<span class="cell">${app && `<small class="app">${escape(app)}</small>`}${!list ? '<strong class="none">—</strong>' : `<strong>${count(mine)}${all ? ` <i>${mine && share < 1 ? '1%未満' : Math.round(share)+'%'}</i>` : ''}</strong>`}</span>`;
    }))}</div>${below}</li>`;
    return first.map((name,i) => box(escape(name),[name],i === 0 && names.length > 1,branch(metric,name))).join('')
      +(rest.length ? box(`ほか${rest.length}種類`,rest,false,'') : '');
  }
  const branch = (metric: Followed, cause: string | null) => { const list = children(metric,cause); return list.length ? `<ul class="twig hoped">${list.map(node).join('')}</ul>` : ''; };
  function node(metric: Followed): string {
    const only = !metric.subjects.some(standing => standing.subject);
    const others = metric.subjects.filter(({subject}) => subject && !apps.includes(subject)).length;
    const more = [!only && metric.subjects.some(standing => !standing.subject) ? '全体' : '',others ? `ほか${others}アプリ` : ''].filter(Boolean).join('、');
    const earlier = shown(metric).flatMap(({app,standing}) => standing?.earlier && !standing.causes
      ? [`${app && escape(app)+' '}${fullTime(standing.earlier.measured/1000,zone).slice(5,10).replace('-','/')} の ${amount(standing.earlier.value,metric.unit)}`] : []);
    const why = causes(metric);
    return `<li id="${metricId(metrics,metric.name)}"><details class="box metric"><summary><span class="what"><b>${escape(metric.name)}</b><small>${targetWords(metric,zone)}${more ? ` <span class="more">· ${more}</span>` : ''}</small></span>${
      cells(metric,shown(metric).map(({app,standing}) => cell(metric,standing,app)))}</summary>
      <div class="detail">${detail({...metric,subjects:[...metric.subjects].sort((a,b) => place(a)-place(b))})}</div></details>${branch(metric,null)}${
      why && `${earlier.length ? `<p class="from">内訳は前の値のもの（${earlier.join('、')}）</p>` : ''}<ul class="twig">${why}</ul>`}</li>`;
  }
  return `<div class="metric-tree cols-${places}"><div class="root"><h2>${escape(goal)}</h2>${apps.length ? `<div class="apps" aria-hidden="true">${apps.map(app => `<span>${escape(app)}</span>`).join('')}</div>` : ''}</div>
    <p class="key">${Object.values(lights).map(one => one.join(' ')).join('　')}${home.size ? '<span>点線の先は「よくなれば上もよくなるはず」という見込みで、足し算ではありません</span>' : ''}</p>
    <ul class="twig">${children(null,null).map(node).join('')}</ul></div>`;
}

export const metricTreeStyles = `
.metric-tree{--near:#FFF0B8;--far:#FBD9D9;margin:10px 0 16px}:root[data-theme=dark] .metric-tree{--near:#43390F;--far:#4D1D22}
@media(prefers-color-scheme:dark){:root:not([data-theme=light]) .metric-tree{--near:#43390F;--far:#4D1D22}}
.metric-tree.cols-1{--apps:1}.metric-tree.cols-2{--apps:2}.metric-tree.cols-3{--apps:3}
.metric-tree .root{display:flex;gap:8px;align-items:center;justify-content:space-between;padding:10px 12px;border-radius:12px;background:var(--ink);color:var(--bg)}.metric-tree .root h2{margin:0;font-size:19px;color:inherit}
.metric-tree .apps,.metric-tree .box:not(details),.metric-tree .metric>summary{display:grid;gap:4px 8px}
.metric-tree .apps{grid-template-columns:repeat(var(--apps),150px);font-size:13px;font-weight:700;text-align:left}.metric-tree .apps span{padding:0 8px;overflow-wrap:anywhere}
.metric-tree .box:not(details),.metric-tree .metric>summary{grid-template-columns:minmax(0,1fr) repeat(var(--apps),150px);padding:7px 12px;align-items:center}
.metric-tree .key{margin:8px 0 0 12px;font-size:13px;color:var(--ink2)}.metric-tree .key span{display:block}
.metric-tree .box{margin-top:8px}.metric-tree .twig{padding-left:26px}.metric-tree .twig>li{position:relative}
.metric-tree .twig>li:before,.metric-tree .twig>li:not(:last-child):after{content:"";position:absolute;left:-14px;top:-8px;border:0 solid var(--edge)}
.metric-tree .twig>li:before{width:14px;height:32px;border-width:0 0 2px 2px;border-radius:0 0 0 6px}.metric-tree .twig>li:not(:last-child):after{bottom:0;border-left-width:2px}.metric-tree .twig>li:not(:last-child):before{border-left-width:0;border-radius:0}
.metric-tree .hoped>li:before,.metric-tree .hoped>li:not(:last-child):after{border-style:dashed}
.metric-tree .box{border-radius:10px;background:var(--surface)}.metric-tree .metric{border:2px solid var(--edge)}.metric-tree .cause{border:1.5px dashed var(--edge)}.metric-tree .cause.most{border-width:3px;border-color:var(--ink)}
.metric-tree .metric>summary{position:relative;cursor:pointer;list-style:none;border-radius:8px}.metric-tree .metric>summary::-webkit-details-marker{display:none}.metric-tree .metric>summary:hover{background:var(--bg)}
.metric-tree .metric>summary .what b:after{content:"";display:inline-block;width:7px;height:7px;margin:0 0 3px 9px;border:solid var(--ink2);border-width:0 2px 2px 0;transform:rotate(45deg)}.metric-tree .metric[open]>summary .what b:after{transform:rotate(-135deg);margin-bottom:-1px}
.metric-tree li:target>.metric{box-shadow:0 0 0 3px var(--you)}
.metric-tree .what,.metric-tree .cell{display:grid;gap:2px;align-content:start;min-width:0;overflow-wrap:anywhere}.metric-tree .what b{font-size:16px}.metric-tree .cause .what b{font-size:14px}.metric-tree .cause.most .what b{font-weight:800}.metric-tree .cause:not(.most) .what b{font-weight:500}
.metric-tree .more{white-space:nowrap}.metric-tree .what small,.metric-tree .cell small,.metric-tree .from{color:var(--ink2);font-size:13px}.metric-tree .from{margin:6px 0 0 26px}
.metric-tree .cell{padding:4px 8px;border-radius:8px}.metric-tree .cell.green{background:var(--land-wash)}.metric-tree .cell.yellow{background:var(--near)}.metric-tree .cell.red{background:var(--far)}.metric-tree .cell.grey{background:var(--bg)}
.metric-tree .cell:is(.green,.yellow,.red,.grey) :is(small,strong,.old){color:var(--ink)}
.metric-tree .cell strong{font-size:17px;line-height:1.3;color:var(--ink);font-variant-numeric:tabular-nums}.metric-tree .cell i{font-style:normal}.metric-tree .cell strong>i[aria-hidden]{font-size:13px}.metric-tree .cell strong.none{font-weight:400;font-size:15px}
.metric-tree .cause .cell{padding-block:0}.metric-tree .cause .cell strong{font-size:14px;font-weight:600}.metric-tree .cause .cell i{font-weight:400;color:var(--ink2);margin-left:4px}
.metric-tree .app{display:none}.metric-tree .whole{grid-column:2/-1}.metric-tree .whole .app{display:block}
.metric-tree .cell svg{display:block;width:100%;height:6px;border-radius:3px}.metric-tree .cell .track{fill:var(--surface)}.metric-tree .cell .fill{fill:var(--ink2)}.metric-tree .goal{stroke:var(--ink);stroke-width:3;vector-effect:non-scaling-stroke}.metric-tree .old{font-style:normal;font-weight:700}
.metric-tree .detail{padding:4px 12px 12px;border-top:1px dashed var(--hair)}
@media(max-width:720px){.metric-tree .apps{display:none}.metric-tree .box:not(details),.metric-tree .metric>summary{grid-template-columns:repeat(var(--apps),minmax(0,1fr));padding:7px 8px;gap:4px 6px}.metric-tree .what,.metric-tree .whole{grid-column:1/-1}
.metric-tree .app{display:block}.metric-tree .cell{padding:3px 6px}.metric-tree .twig{padding-left:14px}.metric-tree .twig>li:before,.metric-tree .twig>li:not(:last-child):after{left:-9px}.metric-tree .twig>li:before{width:9px;height:26px}
.metric-tree .from{margin-left:14px}.metric-tree .key{margin-left:0}}
`;
