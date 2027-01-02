/**
 * What a metric says behind its current value: its words and target, what the missing part consists of, and which other
 * metrics might move it. Counts add up inside one metric only. A hoped-for effect of one metric on another is shown as a
 * hope, beside the two lines that can confirm it.
 */
import type { Cause, Followed, Standing } from '../../records/index.ts';
import { escape, fullTime } from './html.ts';

const count = (value: number) => value.toLocaleString('en-US');
// A share such as 0.79 keeps its digits, and a sum such as 0.1+0.2 shows none of its rounding.
export const plain = (value: number) => String(Number(value.toPrecision(10)));
export const amount = (value: number, unit: string) => escape(plain(value)+(unit === '%' || unit === 'pt' ? unit : ' '+unit));

export const words: Record<Standing['state'],[string,string]> = {
  met:['🟢','達成'],missed:['🟡','未達'],undecided:['⚪\uFE0F','判定不可'],no_target:['⚪\uFE0F','目標なし'],
  failed:['⚪\uFE0F','計測エラー'],unmeasured:['⚪\uFE0F','未計測'],
};

export type Light = 'green' | 'yellow' | 'red' | 'grey';
export const lights: Record<Light,[string,string]> = {green:['🟢','達成'],yellow:['🟡','あと少し'],red:['🔴','遠い'],grey:['⚪\uFE0F','目標なし・未確定']};
/**
 * How far one value is from its target. Near means four fifths of a target to reach, twice a limit to stay under, or
 * five left where none should be. Without a target or a value there is nothing to judge, so it is neither good nor bad.
 */
export function light({direction}: Pick<Followed,'direction'>, {state,value,target}: Standing): Light {
  if (state === 'met') return 'green';
  if (state !== 'missed' || value === null || !target) return 'grey';
  return (direction === 'up' ? value >= target.value*0.8 : value <= (target.value ? target.value*2 : 5)) ? 'yellow' : 'red';
}

/** The target in words. Apps are named only where their targets differ, or where some of them have none. */
export function targetWords(metric: Followed, zone: string | undefined): string {
  if (metric.direction === 'neutral') return '観測のみ';
  const aimed = metric.subjects.filter(standing => standing.target);
  const said = aimed.map(({subject,target}) => [target!.common ? '' : subject,`${amount(target!.value,metric.unit)}${
    metric.direction === 'up' ? '以上' : target!.value ? '以下' : ''}${target!.due ? '（'+fullTime(target!.due/1000,zone).slice(5,10).replace('-','/')+' まで）' : ''}`]);
  if (!said.length) return '目標未設定';
  if (aimed.length === metric.subjects.length && new Set(said.map(([,goal]) => goal)).size === 1) return '目標 '+said[0]![1];
  return '目標 '+[...new Set(said.map(([subject,goal]) => (subject ? escape(subject)+' ' : '')+goal))].join('、');
}

/** Where a link to this metric lands. Names are free text, so the place in the project's list names it. */
export const metricId = (metrics: readonly Followed[], name: string) => `metric-${metrics.findIndex(metric => metric.name === name)}`;

/** Metrics a leader gave a place under the goal. Only these owe a breakdown. */
export const placed = (metric: Followed) => !!metric.path?.length;

// A breakdown can have a dozen causes. The question is where to begin, so the small ones wait behind a line.
const shown = 5;

/** What a value still misses, by cause. Only the largest has a colour, so the eye lands on where to begin. */
export function causeBars({causes,value}: Pick<Standing,'causes'|'value'>, expected: boolean): string {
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
export function sharedCauses(metrics: readonly Followed[], page = ''): string {
  const found = new Map<string,{metric:Followed;subjects:Standing[]}[]>();
  for (const metric of metrics) for (const name of new Set(metric.subjects.flatMap(standing => standing.causes?.filter(cause => cause.count).map(cause => cause.name) ?? []))) {
    found.set(name,[...found.get(name) ?? [],{metric,subjects:metric.subjects}]);
  }
  const rows = [...found].filter(([name,places]) => places.length > 1 && !leftover.test(name)).map(([name,places]) => `<li><b>${escape(name)}</b> ${places.map(({metric,subjects}) =>
    `<a href="${page}#${metricId(metrics,metric.name)}">${escape(metric.name)}</a>（${subjects.flatMap(standing => {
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

export const metricDetailStyles = `
.standing-list>li:target{background:var(--you-wash)}
.standing-row .breakdown,.standing-row .causes-none,.standing-row .earlier-causes{grid-column:1/-1}.breakdown details{margin:0 0 8px}.breakdown summary{font-size:13px;color:var(--ink2);cursor:pointer}
.standings .causes{display:grid;gap:5px;margin:4px 0 8px;font-size:14px}
.causes li{display:grid;grid-template-columns:minmax(0,13em) minmax(60px,1fr) 8em minmax(0,11em);gap:2px 12px;align-items:center}
.causes span{overflow-wrap:anywhere}.causes b{text-align:right;font-variant-numeric:tabular-nums;font-weight:600}.causes i{display:inline-block;min-width:3em;font-style:normal;font-weight:400;color:var(--ink2);font-size:13px}.causes small{color:var(--ink2);font-size:13px}
.causes svg{display:block;width:100%;height:8px;border-radius:4px}.causes .track{fill:var(--hair)}.causes .fill{fill:var(--edge)}
.causes .most .fill{fill:var(--you)}.causes .most span,.causes .most b{font-weight:700}
.standings .causes-none,.standings .earlier-causes{margin:0;font-size:13px;color:var(--ink2)}
.shared{margin:12px 0;padding:12px 16px;border-radius:12px;background:var(--you-wash)}.shared h3{margin:0 0 4px;font-size:15px}.shared ul{margin:0;padding:0;list-style:none;font-size:14px}.shared li{margin-top:4px;overflow-wrap:anywhere}
.hopes{margin-top:6px;font-size:14px}.hopes p{margin:0}.hopes .hope{padding:1px 8px;border:1px dashed var(--edge);border-radius:9px;font-size:13px}
.hopes details{margin:4px 0 0}.hopes summary{font-size:13px;color:var(--ink2);cursor:pointer}.hopes li{display:flex;flex-wrap:wrap;gap:6px 24px;align-items:end;padding:8px 0}.hopes li>b{flex-basis:100%}.hopes li>span{display:grid}
@media(max-width:720px){.causes li{grid-template-columns:minmax(0,1fr) auto}.causes svg{grid-column:1/-1;grid-row:2}.causes small{grid-column:1/-1}}
`;
