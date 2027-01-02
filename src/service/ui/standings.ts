/**
 * The metrics of the store as the screens show them: value now, distance to the target, a small line of past values, and
 * a mark for an old value. It never averages, and it never joins values measured under different conditions.
 */
import type { Followed, Standing } from '../../records/index.ts';
import { compactTime, escape, fullTime } from './html.ts';
import { amount, causeBars, hopes, light, lights, metricDetailStyles, metricId, placed, plain, sharedCauses, targetWords, words } from './metric-detail.ts';
import { metricTree, metricTreeStyles } from './metric-tree.ts';

const kinds: Record<string,string> = {result:'成果',leading:'先行',guard:'監視'};

const wide = 132, high = 34, edge = 4;
/** Points stand by time. A new condition starts a new line, and a failed measurement breaks it. */
export function trendLine(standing: Pick<Standing,'trend'|'target'>, label: string): string {
  const points = standing.trend.filter((point): point is typeof point & {value:number} => point.value !== null);
  if (points.length < 2) return '';
  const aim = standing.target?.value;
  const values = [...points.map(point => point.value),...aim === undefined ? [] : [aim]];
  const low = Math.min(...values), top = Math.max(...values), first = points[0]!.measured, span = points.at(-1)!.measured-first;
  const x = (measured: number) => (edge+(span ? (measured-first)/span : 0.5)*(wide-2*edge)).toFixed(1);
  const y = (value: number) => (high-edge-(top === low ? 0.5 : (value-low)/(top-low))*(high-2*edge)).toFixed(1);
  const lines: string[][] = [];
  let before: string | null = null;
  for (const point of standing.trend) {
    if (point.value === null) { before = null; continue; }
    if (point.condition !== before) lines.push([]);
    lines.at(-1)!.push(`${x(point.measured)},${y(point.value)}`);
    before = point.condition;
  }
  const last = points.at(-1)!;
  return `<svg class="trend" role="img" aria-label="${escape(label)}" viewBox="0 0 ${wide} ${high}">${aim === undefined ? '' : `<line class="aim-line" x1="0" x2="${wide}" y1="${y(aim)}" y2="${y(aim)}"/>`}`
    + lines.map(line => line.length > 1 ? `<polyline points="${line.join(' ')}"/>` : `<circle r="2" cx="${line[0]!.split(',')[0]}" cy="${line[0]!.split(',')[1]}"/>`).join('')
    + `<circle class="now" r="3" cx="${x(last.measured)}" cy="${y(last.value)}"/></svg>`;
}

export type StandingsView = { zone?: string; now: number; action: string; manage: boolean; department?: string; top?: boolean };

function standingRow(metric: Followed, standing: Standing, view: StandingsView): string {
  const {state,value,target,distance,measured} = standing;
  const day = (ms: number) => fullTime(ms/1000,view.zone).slice(5,10).replace('-','/');
  const subject = standing.subject || (metric.subjects.length > 1 ? '全体' : '');
  const [,word] = words[state], [sign] = lights[light(metric,standing)];
  const pairs = metric.departments.map(department => department.pair).filter(Boolean);
  const say = state === 'missed' ? `目標まで ${amount(distance!,metric.unit === '%' ? 'pt' : metric.unit)}`
    : state === 'undecided' ? `${word} · 関連指標${pairs.length ? '（'+escape([...new Set(pairs)].join('・'))+'）' : ''}が未計測`
    : state === 'failed' ? `${word} · ${escape(standing.reason ?? '')}` : word;
  const conditions = [standing.revision && 'アプリ '+standing.revision,standing.tools,standing.options].filter(Boolean).join(' · ');
  const line = trendLine(standing,`${metric.name}${subject ? ' '+subject : ''} の推移（${standing.trend.length}回）`);
  const past = standing.trend.slice(-10).reverse().map(point => `<li><span>${day(point.measured)}</span> <b>${point.value === null ? '計測エラー' : amount(point.value,metric.unit)}</b></li>`).join('');
  return `<li class="standing-row"><span class="subject">${escape(subject)}</span><strong${value === null ? ' class="none"' : ''}>${value === null ? '—' : amount(value,metric.unit)}</strong>
    <span class="verdict"><span class="light" aria-hidden="true">${sign}</span> ${say}${standing.stale ? ` <em class="old">${Math.floor((view.now-measured!)/86_400_000)}日前の値</em>` : ''}</span>
    ${line}
    ${measured === null ? '' : `<details class="basis"><summary>${escape(compactTime(measured/1000,view.zone,view.now/1000))} · ${escape(standing.recorder ?? '')}</summary>
      <p>${escape(standing.evidence ?? '')}${standing.numerator === null ? '' : `<br>${plain(standing.numerator)} / ${plain(standing.denominator!)}`}${conditions ? '<br>'+escape(conditions) : ''}</p>${standing.cause_evidence ? `<p>内訳: ${escape(standing.cause_evidence)} · ${escape(standing.cause_recorder ?? '')}</p>` : ''}${past ? `<ol>${past}</ol>` : ''}</details>`}${metric.direction === 'neutral' ? '' : standing.earlier ? `<p class="earlier-causes">いまの値の内訳は未計測。次は ${day(standing.earlier.measured)} の ${amount(standing.earlier.value,metric.unit)} のときの内訳</p>${causeBars(standing.earlier,true)}` : causeBars(standing,placed(metric))}</li>`;
}

// The form saves the owner's own target. It states the one meaning of an empty value.
function targetForm(metric: Followed, view: StandingsView): string {
  const subjects = ['',...metric.subjects.map(standing => standing.subject).filter(Boolean)];
  return `<details class="set-target"><summary>目標を編集</summary><form method="post" action="${view.action}">
    <input type="hidden" name="target" value="${escape(metric.name)}">${view.department === undefined ? '' : `<input type="hidden" name="role" value="${escape(view.department)}">`}
    <label>対象 <select name="subject">${subjects.map(subject => `<option value="${escape(subject)}">${escape(subject || '共通')}</option>`).join('')}</select></label>
    <label>目標（${escape(metric.unit)}、${metric.direction === 'up' ? '以上' : '以下'}） <input name="value" inputmode="decimal" maxlength="24" autocomplete="off"></label>
    <label>期限（任意） <input type="date" name="due"></label>
    <small>目標を空にすると、目標なしになります。前の目標は記録に残ります。</small><button>目標を保存</button></form></details>`;
}

function metricParts(metric: Followed, view: StandingsView, all: readonly Followed[]): { owners: string; body: string } {
  const owners = metric.departments.filter(department => department.role !== view.department)
    .map(department => `<a href="${view.action}&amp;dept=${encodeURIComponent(department.role)}">${escape(department.role)}</a> ${kinds[department.kind] ?? ''}`);
  const mine = metric.departments.find(department => department.role === view.department);
  const nobody = metric.departments.length ? '' : `<em>担当なし</em>${metric.former ? '（前は '+escape(metric.former.role)+(metric.former.successor ? '、候補は '+escape(metric.former.successor) : '')+'）' : ''}`;
  return {owners:[mine ? kinds[mine.kind] ?? '' : '',...owners,nobody].filter(Boolean).join(' · '),
    body:`<ul class="standing-rows">${metric.subjects.map(standing => standingRow(metric,standing,view)).join('')}</ul>${hopes(metric,all,trendLine)}
    <div class="metric-foot"><details class="about"><summary>内容・計測方法</summary><p>${escape(metric.confirms)}</p><p>${escape(metric.method)}${metric.version > 1 ? '（'+metric.version+'版）' : ''}</p>${
      metric.path?.length ? '<p>'+metric.path.map(escape).join(' › ')+'</p>' : ''}</details>
    ${view.manage && metric.direction !== 'neutral' ? targetForm(metric,view) : ''}</div>`};
}

function metricCard(metric: Followed, view: StandingsView, all: readonly Followed[]): string {
  const {owners,body} = metricParts(metric,view,all);
  return `<li id="${metricId(all,metric.name)}"><div class="metric-head"><b>${escape(metric.name)}</b><span class="aim">${targetWords(metric,view.zone)}</span>
    <small>${owners}</small></div>
    ${body}</li>`;
}

export function standingsBlock(metrics: readonly Followed[], view: StandingsView): string {
  if (!metrics.length) return '';
  const seen = metrics.flatMap(metric => metric.direction === 'neutral' ? [] : metric.subjects.map(standing => light(metric,standing)));
  const tally = `<p class="tally">${(Object.keys(lights) as (keyof typeof lights)[]).map(one => `${lights[one].join(' ')} ${seen.filter(other => other === one).length}`).join(' · ')}</p>`;
  // A department follows a few metrics and works on them, so its page shows them opened.
  if (view.department !== undefined) return `<div class="standings"><h2>Metrics</h2>${tally}
    ${view.top ? '' : sharedCauses(metrics)}<ul class="standing-list">${metrics.map(metric => metricCard(metric,view,metrics)).join('')}</ul></div>`;
  const goals = [...new Set(metrics.flatMap(metric => metric.path?.[0] ?? []))];
  return `<div class="standings">${metricTree(metrics,goals.length === 1 ? goals[0]! : 'Metrics',view.zone,metric => { const {owners,body} = metricParts(metric,view,metrics); return `<p class="owners">${owners}</p>${body}`; })}</div>`;
}

export const standingsStyles = metricDetailStyles+metricTreeStyles+`
.standings{margin:10px 0 26px}.standings .tally{font-size:14px;color:var(--ink2)}
.standing-list,.standings ul,.standings ol{list-style:none;margin:0;padding:0}
.standing-list{border:1px solid var(--hair);border-radius:12px;background:var(--surface)}
.standing-list>li{padding:12px 16px}.standing-list>li+li{border-top:1px solid var(--hair)}
.metric-head{display:flex;flex-wrap:wrap;gap:2px 14px;align-items:baseline}.metric-head small{margin-left:auto}.metric-head b{min-width:0;overflow-wrap:anywhere}
.standings .owners{margin:6px 0 0;font-size:13px;color:var(--ink2)}
.standings .aim{color:var(--ink2);font-size:14px}
.standing-row{display:grid;grid-template-columns:minmax(0,8em) minmax(5em,auto) minmax(0,1fr) ${wide}px;gap:2px 14px;align-items:center;padding:6px 0}.standing-row .subject,.standing-row strong,.standing-row .trend{grid-row:1/3}.standing-row .trend{grid-column:4}
.standing-row strong{font-size:18px;color:var(--ink);font-variant-numeric:tabular-nums}.standing-row strong.none{color:var(--ink2);font-weight:400}
.standing-row .subject,.standing-row .verdict{font-size:14px;overflow-wrap:anywhere}.standing-row .old{font-style:normal;color:var(--stuck,#a15c00);white-space:nowrap}
.standing-row .basis{grid-column:3;margin:0;font-size:13px}.standing-row .basis summary,.standings .about summary,.set-target summary{color:var(--ink2);font-size:13px;cursor:pointer}
.standing-row .basis p{margin:4px 0;overflow-wrap:anywhere}.standing-row .basis li{display:inline-block;margin-right:14px}
.metric-foot{display:flex;flex-wrap:wrap;gap:0 20px}.metric-foot details[open]{flex-basis:100%}.standings .about,.set-target{margin:4px 0 0;font-size:14px}.standings .about p{margin:4px 0;overflow-wrap:anywhere}
.set-target form{display:flex;flex-wrap:wrap;gap:8px 14px;align-items:end;margin:8px 0}.set-target small{flex-basis:100%}
.trend{width:${wide}px;height:${high}px;overflow:visible}.trend polyline{fill:none;stroke:var(--ink2);stroke-width:1.5;stroke-linejoin:round}
.trend circle{fill:var(--ink2)}.trend .now{fill:var(--ink)}.trend .aim-line{stroke:var(--ink2);stroke-width:1;stroke-dasharray:3 3;opacity:.6}
@media(max-width:720px){.standing-row{grid-template-columns:minmax(0,1fr) auto}.standing-row .subject,.standing-row strong,.standing-row .trend{grid-row:auto}.standing-row .verdict{grid-column:1}.standing-row .trend{grid-column:2}.standing-row .basis{grid-column:1/-1}.metric-head small{margin-left:0;flex-basis:100%}}
`;
