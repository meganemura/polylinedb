/**
 * The Issues page as a floor: one lane for each department, where an issue is a box that moves from the pile on the left,
 * over the workbench, to the pile of done ones. The owner opens a box only to look; what waits for the owner stands on top.
 */
import type { Box, Stage } from '../../records/index.ts';
import { document, escape, issueHref, pageHead, priorityChip, projectHref, title, type OwnerItem, type TabCounts, type Viewer } from './html.ts';
import { benchFaces, type visualBoard } from './roster.ts';

type Board = Awaited<ReturnType<typeof visualBoard>>;
const day = 86_400_000;
const words: Record<Stage,string> = {waiting:'未着手',bench:'作業中',release:'リリース待ち',done:'完了'};
const stages = ['waiting','bench','release','done'] as const;
/** What the address calls the issues no department holds. */
export const unplaced = '未設定';

// A pile says how much there is, not what is in it, so it stops growing where the number says it better.
const high = 6, columns = 4, onBench = 3, behind = 2, beside = 3;

const named = (box: Box) => title(box.text) || box.id;
function stateOf(box: Box, now: number): string {
  if (box.stage !== 'bench') return words[box.stage];
  if (box.stopped === null) return words.bench;
  const days = Math.floor((now-box.stopped)/day);
  return days > 0 ? `${days}日停止` : '停止中';
}
// The same words for the tip and for a reader who hears the page.
const about = (box: Box, now: number) => `title="${escape(stateOf(box,now)+(box.holder ? '・'+box.holder : ''))}&#10;${escape(named(box))}" aria-label="${escape(box.id)} ${escape(named(box))}、${escape(stateOf(box,now))}"`;

/** The drawings the boxes on a page share. It stands once, before the first lane. */
export const floorDrawings = `<svg class="sprite" aria-hidden="true" focusable="false"><symbol id="box" viewBox="0 0 66 50"><path d="M7 2h52l6 10H1z" fill="#F0CB9B" stroke="#7A4E22" stroke-width="1.5" stroke-linejoin="round"/><rect x="1" y="12" width="64" height="37" rx="2" fill="#E3B47C" stroke="#7A4E22" stroke-width="1.5"/><path d="M28 2h10l1 10v8H27v-8z" fill="#F7E6C8"/></symbol>
<symbol id="box-held" viewBox="0 0 66 50"><use href="#box"/><path d="M1 44h64" stroke="#C2370B" stroke-width="6" stroke-dasharray="7 5"/></symbol>
<symbol id="box-open" viewBox="0 0 66 57"><path d="M1 19h64v35a2 2 0 01-2 2H3a2 2 0 01-2-2z" fill="#E3B47C" stroke="#7A4E22" stroke-width="1.5"/><path d="M1 19L9 3l20 5 4 11zM65 19L57 3 37 8l-4 11z" fill="#F0CB9B" stroke="#7A4E22" stroke-width="1.5" stroke-linejoin="round"/><rect x="20" y="29" width="26" height="16" rx="2" fill="#fff"/><path d="M25 35h16M25 39h10" stroke="#5B2EE8" stroke-width="2" stroke-linecap="round"/></symbol></svg>`;
const drawing = (name: string) => `<svg aria-hidden="true"><use href="#${name}"/></svg>`;

function heap(boxes: readonly Box[], now: number): string {
  // The first in order lies on top of the last column.
  const drawn = boxes.slice(0,high*columns).reverse();
  const stacks = Array.from({length:Math.ceil(drawn.length/high)},(_,at) => drawn.slice(at*high,(at+1)*high));
  return `<span class="heap">${stacks.map(stack => `<span>${stack.map(box => `<a class="tipped" href="${escape(issueHref(box.id))}" ${about(box,now)}></a>`).join('')}</span>`).join('')}</span>`;
}

function bench(boxes: readonly Box[], faces: ReturnType<typeof benchFaces> | null, now: number, all: string): string {
  if (!boxes.length && !faces) return '';
  // Held ones first, then the one that has stood still the longest.
  const on = [...boxes].sort((a,b) => (a.stopped ?? 0)-(b.stopped ?? 0));
  const top = on.slice(0,onBench).map(box => {
    const number = box.id.slice(box.id.lastIndexOf('-')+1);
    return `<a class="box tipped${box.stopped === null ? '' : ' held'}" href="${escape(issueHref(box.id))}" ${about(box,now)}>${box.stopped === null ? '' : `<small>${stateOf(box,now).replace('停止','<i>停止</i>')}</small>`}<span>${drawing(box.stopped === null ? 'box' : 'box-held')}<b${number.length > 5 ? ' class="long"' : ''}>${escape(number)}</b></span></a>`;
  }).join('');
  const more = on.length > onBench ? `<a class="more" href="${all}#bench">他 ${on.length-onBench}件</a>` : '';
  // A full bench leaves no room behind it, so everybody stands beside it.
  const working = faces?.working ?? [], room = on.length < onBench ? behind : 0, rest = [...working.slice(room),...faces?.beside ?? []];
  return `<div class="table${on.length ? '' : ' clear'}"><div class="top-of">${top}${on.length ? '' : '<span class="free">空いています</span>'}${working.slice(0,room).map(face => `<span class="walk">${face}</span>`).join('')}</div><i aria-hidden="true"></i></div>
    <div class="beside">${more}${rest.slice(0,beside).join('')}${rest.length > beside ? `<small>+${rest.length-beside}</small>` : ''}</div>`;
}

const at = (boxes: readonly Box[], stage: Stage) => boxes.filter(box => box.stage === stage);
const floorHref = (project: string, department: string) => escape(`${projectHref(null,project)}?department=${encodeURIComponent(department)}`);

/** One department, from its pile to what it finished. Without a name it stands on the department's own page. */
export function lane(boxes: readonly Box[], view: { project: string; department: string | null; named: boolean; board: Board | null; now: number; releases: boolean }): string {
  const {project,department,board,now,releases} = view, all = floorHref(project,department ?? unplaced);
  const cell = (stage: Stage, inner: string) => {
    const count = at(boxes,stage).length, known = stage !== 'release' || releases;
    const number = known ? String(count) : '–', label = `${words[stage]} ${known ? count+'件' : 'リリースの時刻がまだありません'}`;
    return `<div class="stage ${stage}${count ? '' : ' none'}" role="group" aria-label="${label}">${stage === 'bench' ? '' : `<a class="count" href="${all}#${stage}" aria-label="${label}">${number}</a>`}${inner}<a class="cap" href="${all}#${stage}">${words[stage]} <b>${number}</b></a></div>`;
  };
  const faces = department !== null && board ? benchFaces(board,project,department) : null;
  return `<section class="lane${view.named ? '' : ' bare'}" aria-label="${escape(department ?? '部署未設定')}">${view.named ? `<h2><a href="${all}">${escape(department ?? '部署未設定')}</a></h2>` : ''}${
    stages.map(stage => cell(stage,stage === 'bench' ? bench(at(boxes,stage),faces,now,all) : heap(at(boxes,stage),now))).join('')}</section>`;
}
export const laneHead = (bare = false) => `<div class="lane-head${bare ? ' bare' : ''}" aria-hidden="true">${bare ? '' : '<span></span>'}${stages.map(stage => `<span class="${stage}">${words[stage]}</span>`).join('')}</div>`;

const shownOwner = 6;
function ownerPart(items: readonly OwnerItem[], project: string): string {
  if (!items.length) return '';
  const card = (item: OwnerItem) => `<article><svg class="open" aria-hidden="true"><use href="#box-open"/></svg><div><h3>${escape(item.text)}</h3>${item.context ? `<p>${escape(item.context)}</p>` : ''}<small>${escape(item.source)}</small></div><a class="btn" href="${escape(item.href)}">${escape(item.action)}</a></article>`;
  return `<section class="for-owner" aria-labelledby="for-owner"><h2 id="for-owner">要対応 <small>${items.length}件</small></h2><div>${items.slice(0,shownOwner).map(card).join('')}</div>${
    items.length > shownOwner ? `<a href="/ui/today?project=${encodeURIComponent(project)}&amp;tasks=1">残り${items.length-shownOwner}件を見る</a>` : ''}</section>`;
}

/** Every issue of one lane by its title, so no box has to be pointed at to learn what it is. */
function listed(boxes: readonly Box[], now: number): string {
  return stages.filter(stage => stage !== 'release' || at(boxes,stage).length).map(stage => {
    const rows = at(boxes,stage);
    return `<section class="listed ${stage}" id="${stage}"><h2>${words[stage]} <small>${rows.length}件</small></h2>${rows.length ? `<ul>${rows.map(box =>
      `<li><a href="${escape(issueHref(box.id))}"><span class="mono">${escape(box.id)}</span><b>${escape(named(box))}</b><span>${box.holder ? escape(box.holder) : box.stopped === null ? '' : `<em>${stateOf(box,now)}</em>`}</span>${stage === 'done' ? '' : priorityChip(box.priority)}</a></li>`).join('')}</ul>` : '<p>ありません</p>'}</section>`;
  }).join('');
}

export function floorPage(page: { boxes: readonly Box[]; board: Board; project: string; department?: string; releases: boolean }, viewer: Viewer, counts: TabCounts): string {
  const {board,project,department} = page, now = viewer.now*1000, home = projectHref(null,project);
  const roles = board.roles.map(row => String(row.role));
  const lanes = new Map<string | null,Box[]>();
  for (const box of page.boxes) lanes.set(box.department,[...lanes.get(box.department) ?? [],box]);
  const view = {project,board,now,releases:page.releases};
  const choice = (href: string, text: string, current: boolean) => `<a href="${href}"${current ? ' aria-current="page"' : ''}>${escape(text)}</a>`;
  const choose = `<details class="choose"><summary class="btn ghost">部署: ${escape(department ?? 'すべて')}</summary><div>${choice(escape(home),'すべて',department === undefined)}${
    [...roles,...(lanes.has(null) ? [unplaced] : [])].map(role => choice(floorHref(project,role),role,role === department)).join('')}</div></details>`;
  const controls = `<div class="floor-head">${pageHead(department === undefined || department === unplaced ? 'Issues' : department)}<div>${choose}<a class="btn ghost" href="${escape(home)}?view=list">一覧で見る</a></div></div>`;
  let body: string;
  if (department !== undefined) {
    const role = department === unplaced ? null : department, boxes = lanes.get(role) ?? [];
    body = `<div class="floor">${laneHead(true)}${lane(boxes,{...view,department:role,named:false})}</div>${listed(boxes,now)}`;
  } else {
    const order = [...roles,...[...lanes.keys()].filter(role => role !== null && !roles.includes(role)),null] as (string | null)[];
    const busy = order.filter(role => lanes.has(role)), idle = roles.filter(role => !lanes.has(role));
    body = `${ownerPart(viewer.owner ?? [],project)}<div class="floor">${busy.length ? laneHead()+busy.map(role => lane(lanes.get(role)!,{...view,department:role,named:true})).join('') : '<p>チケットはまだありません。</p>'}${
      idle.length ? `<p class="idle"><b>仕事がない部署</b>${idle.map(role => `<a href="${floorHref(project,role)}">${escape(role)}</a>`).join('')}</p>` : ''}</div>`;
  }
  return document({title:department === undefined ? 'Issues' : department+' · Issues',viewer,counts,tab:'issues',body:`<style>${floorStyles}</style>${floorDrawings}<div class="floor-page" lang="ja">${controls}${body}</div>`});
}

export const floorStyles = `
.floor-page{display:flex;flex-direction:column;gap:18px;margin-bottom:24px}
.floor-head{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px}.floor-head>div:last-child{display:flex;gap:10px}
.choose{position:relative}.choose summary{list-style:none;cursor:pointer}.choose summary::-webkit-details-marker{display:none}.choose summary::after{content:"";width:7px;height:7px;margin:-4px 2px 0 8px;border:solid currentColor;border-width:0 2px 2px 0;transform:rotate(45deg)}
.choose>div{position:absolute;right:0;z-index:5;display:flex;flex-direction:column;width:max-content;max-height:60vh;overflow:auto;margin-top:6px;padding:6px;border:1px solid var(--hair);border-radius:12px;background:var(--surface);box-shadow:0 8px 24px rgba(15,18,32,.2)}
.choose>div a{display:flex;align-items:center;min-height:40px;padding:0 12px;border-radius:8px;color:var(--ink);text-decoration:none}.choose>div a:hover,.choose>div a[aria-current]{background:var(--bg)}.choose>div a[aria-current]{font-weight:700}
.for-owner{padding:18px;border-radius:18px;background:var(--you-wash)}.for-owner h2{margin:0 0 12px;font-size:20px;color:var(--you)}.for-owner h2 small{margin-left:6px;font-size:15px;color:var(--ink)}
.for-owner>div{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,420px),1fr));gap:12px}.for-owner>a{display:inline-block;margin-top:12px}
.for-owner article{display:flex;align-items:center;gap:14px;min-width:0;margin:0;padding:14px 16px;border:1px solid var(--hair);border-radius:14px;background:var(--surface)}.for-owner article>div{flex:1;min-width:0}
.for-owner .open{flex:none;width:64px;height:55px}.for-owner h3{margin:0;font-size:17px;line-height:1.45;overflow-wrap:anywhere}.for-owner p{margin:0;font-size:14px;color:var(--ink2);overflow-wrap:anywhere}.for-owner article small{font-size:13px;color:var(--ink2)}
.for-owner .btn{flex:none;background:var(--you);border-color:var(--you);color:var(--on)}
.floor{--bench:#525A78;padding:18px 20px 16px;border:1px solid var(--hair);border-radius:18px;background:var(--surface)}
.lane,.lane-head{display:grid;grid-template-columns:140px minmax(112px,1fr) minmax(0,2.1fr) 112px 112px;gap:0 20px}.lane.bare,.lane-head.bare{grid-template-columns:minmax(112px,1fr) minmax(0,2.1fr) 112px 112px}
.lane-head{font-size:15px;font-weight:700;color:var(--ink2)}.lane-head .bench{color:var(--agents)}.lane-head .release{color:var(--you)}.lane-head .done{color:var(--land)}
.lane{position:relative;min-height:104px;margin:0;padding:18px 0 0}.lane::after{content:"";position:absolute;left:160px;right:0;bottom:0;height:2px;background:var(--hair)}.lane.bare::after{left:0}
.lane h2{align-self:end;margin:0;padding-bottom:4px;font-size:15px;line-height:20px;overflow-wrap:anywhere}.lane h2 a{color:var(--ink);text-decoration:none}.lane h2 a:hover{text-decoration:underline}
.stage{display:flex;flex-direction:column;align-items:flex-start;justify-content:flex-end;min-width:0;padding-bottom:2px}.stage .cap{display:none}
.stage .count{min-width:24px;padding:3px 0;font-size:15px;font-weight:700;line-height:18px;text-decoration:none;color:var(--ink2)}.stage .count:hover{text-decoration:underline}.release .count{color:var(--you)}.done .count{color:var(--land)}.stage.none .count{color:var(--edge)}
.heap{--w:34px;display:flex;align-items:flex-end;gap:2px}.heap span{display:flex;flex-direction:column-reverse}
.heap a{display:block;box-sizing:border-box;width:var(--w);height:calc(var(--w)*.7);border:1.5px solid #7A4E22;border-radius:2px;background:linear-gradient(90deg,transparent 42%,#F7E6C8 42% 58%,transparent 58%),#E3B47C}.heap a:nth-child(3n+2){background-color:#C99258}.heap span:nth-child(even) a{background-color:#E3B47C}.heap span:nth-child(even) a:nth-child(3n+1){background-color:#C99258}
.heap a:hover,.heap a:focus-visible{outline:3px solid var(--you);outline-offset:0;position:relative;z-index:1}
.stage.bench{display:grid;grid-template-columns:minmax(0,1fr) 100px;gap:14px;align-items:end;padding:0}
.top-of{position:relative;display:flex;align-items:flex-end;gap:12px;min-height:54px;padding:0 16px}.table{min-width:0}
.table>i{display:block;height:29px;border-top:9px solid var(--bench);border-radius:3px 3px 0 0;background:linear-gradient(var(--bench),var(--bench)) 22px 0/7px 100% no-repeat,linear-gradient(var(--bench),var(--bench)) calc(100% - 22px) 0/7px 100% no-repeat}.table.clear{--bench:#B9BFD0}
.box{position:relative;flex:none;display:block;width:66px;text-decoration:none;color:#0F1220;z-index:1}.box svg{display:block;width:100%;aspect-ratio:66/50}.box:hover svg,.box:focus-visible svg{filter:brightness(1.08)}
.box>span{position:relative;display:block}.box small i{font-style:normal}.box b{position:absolute;left:12%;right:12%;bottom:18%;height:38%;display:grid;place-items:center;border-radius:2px;background:#fff;font:700 13px/1 var(--mono)}.box b.long{left:5%;right:5%;font-size:11px}
.box small{display:block;margin:0 -8px 3px;text-align:center;white-space:nowrap;font-size:12px;font-weight:700;color:var(--stuck)}
.beside .more{flex-basis:100%;font-size:13px;color:var(--ink2)}.table .free{flex:1;align-self:center;text-align:center;font-size:14px;color:var(--ink2)}
.walk{flex:none;margin-left:10px}.walk svg,.beside svg{display:block}.walk a,.beside a{display:block}.beside{display:flex;flex-wrap:wrap;align-items:flex-end;gap:4px}.beside small{color:var(--ink2);font-size:12px}
.idle{display:flex;flex-wrap:wrap;gap:4px 16px;margin:0;padding-top:16px;font-size:14px}.idle a{color:var(--ink2)}
.listed{border:1px solid var(--hair);border-radius:14px;background:var(--surface);scroll-margin-top:calc(var(--frame-h,0px) + 12px)}.listed h2{margin:0;padding:12px 16px;font-size:16px;color:var(--ink2)}.listed h2 small{font-size:13px;color:var(--ink2)}.listed.bench h2{color:var(--agents)}.listed.release h2{color:var(--you)}.listed.done h2{color:var(--land)}.listed>p{margin:0;padding:0 16px 14px;color:var(--ink2)}
.listed ul{list-style:none;margin:0;padding:0}.listed li{border-top:1px solid var(--hair)}.listed li a{display:grid;grid-template-columns:128px minmax(0,1fr) auto auto;gap:2px 12px;align-items:center;min-height:48px;padding:6px 16px;color:var(--ink);text-decoration:none}.listed li a:hover b{text-decoration:underline}.listed li .mono{font-size:13px;color:var(--ink2)}.listed li b{overflow-wrap:anywhere}.listed li a>span{font-size:13px;color:var(--ink2)}.listed em{font-style:normal;font-weight:700;color:var(--stuck)}
@media(prefers-color-scheme:dark){:root:not([data-theme=light]) .floor{--bench:#6B7391}:root:not([data-theme=light]) .table.clear{--bench:#3A4058}}
@media(prefers-reduced-motion:no-preference){.walk{animation:stroll 12s ease-in-out infinite}.walk+.walk{animation-duration:15s;animation-delay:-4s;animation-direction:reverse}.lane:nth-of-type(even) .walk{animation-duration:17s;animation-delay:-9s}.lane:nth-of-type(3n) .walk{animation-duration:13s;animation-delay:-2s}
.walk:hover,.walk:focus-within{animation-play-state:paused}
@keyframes stroll{0%,30%{transform:none}33%{transform:translate(calc(9px*var(--stroll,1)),-4px)}36%,62%{transform:translateX(calc(18px*var(--stroll,1)))}65%{transform:translate(calc(8px*var(--stroll,1)),-4px)}68%,100%{transform:none}}}
@media(max-width:1100px){.lane-head{display:none}.floor{display:flex;flex-direction:column;gap:12px;padding:0;border:0;background:transparent}
.lane,.lane.bare{grid-template-columns:80px minmax(0,1fr) 54px 50px;gap:6px 0;min-height:0;padding:12px 10px 8px;border:1px solid var(--hair);border-radius:14px;background:var(--surface)}.lane::after{display:none}.lane h2{grid-column:1/-1;font-size:16px}
.stage{align-items:center;padding:0}.stage .count{display:none}.stage .cap{display:block;width:100%;min-height:42px;padding-top:4px;border-top:2px solid var(--hair);text-align:center;font-size:12px;font-weight:700;line-height:17px;text-decoration:none;color:var(--ink2)}.stage .cap b{white-space:nowrap}.stage.bench .cap{grid-column:1/-1;color:var(--agents)}.stage.release .cap{color:var(--you)}.stage.done .cap{color:var(--land)}.stage.none .cap{color:var(--edge)}
.heap{--w:18px;gap:1px}.stage.bench{grid-template-columns:minmax(0,1fr) auto;gap:0 4px;align-content:end;padding:0}.top-of{gap:3px;min-height:42px;padding:0 4px}.box{width:33px}.box b{left:4%;right:4%;height:46%;font-size:10px}.box b.long{left:0;right:0;font-size:8px}.box small{font-size:10px;margin:0 -6px 2px}.beside .more{display:none}.box small i{display:none}.table .free{font-size:12px}
.walk{--stroll:.15;margin-left:0}.walk+.walk{margin-left:-6px}.walk svg{width:25px;height:auto}.table>i{height:24px;background-position:12px 0,calc(100% - 12px) 0}.beside{flex-direction:column;flex-wrap:nowrap;align-items:center;gap:2px}.beside svg{width:20px;height:auto}.beside:empty{display:none}
.for-owner{padding:14px}.for-owner article{flex-wrap:wrap}.for-owner .open{width:48px;height:41px}.for-owner .btn{width:100%}
.listed li a{grid-template-columns:minmax(0,1fr) auto}.listed li b{grid-column:1/-1;grid-row:2}.listed li a>span:nth-of-type(2){grid-row:3}.listed li .chip{grid-row:1;grid-column:2}.idle{padding:0 4px}}
@media(min-width:640px) and (max-width:1100px){.lane,.lane.bare{grid-template-columns:110px minmax(0,1fr) 110px 80px}.heap{--w:24px}.box{width:52px}.box b{font-size:12px}.walk svg{width:32px}}
`;
