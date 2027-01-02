/** Verifies the metrics as one tree: where each metric and cause stands, what is in sight without opening anything, the light of a value, what a breakdown says, and that a hope never reads as a sum. */
import { it } from 'node:test';
import assert from 'node:assert/strict';
import type { Cause, Followed, Standing } from '../src/records/index.ts';
import { standingsBlock } from '../src/service/ui/standings.ts';

const now = Date.UTC(2027,0,10), day = 86_400_000;
const at = (subject: string, value: number | null, causes?: Cause[], trend = [value]): Standing => ({subject,state:value === null ? 'unmeasured' : 'no_target',stale:false,value,
  numerator:null,denominator:null,measured:value === null ? null : now,recorder:'types',evidence:'run',reason:null,revision:'a',tools:'',options:'',value_id:1,target:null,distance:null,
  trend:trend.map((value,i) => ({value,measured:now-(trend.length-1-i)*day,condition:'a'})),...causes ? {causes} : {}});
const metric = (name: string, more: Partial<Followed>): Followed => ({name,confirms:'c',unit:'%',direction:'up',stale_days:7,version:1,method:'m',departments:[],former:null,subjects:[at('Shop',null)],...more});
const show = (metrics: Followed[], department?: string) => standingsBlock(metrics,{now,action:'/b?x=1',manage:false,department});
const card = (html: string, n: number) => html.split(`<li id="metric-${n}">`)[1]!.split('<li id="metric-')[0]!;

const metrics = [
  metric('Renames',{path:['Safe','Useful'],hypotheses:['Typed'],subjects:[at('Shop',40,[{name:'Unread',count:10,freed:0},{name:'No <type>',count:50,freed:7}],[30,40]),at('Blog',90,[])]}),
  metric('Bugs found',{path:['Safe','Useful'],subjects:[at('Shop',20,[{name:'No <type>',count:1},{name:'Same type',count:999}]),at('Blog',10)]}),
  metric('Typed',{path:['Safe','Typed values'],subjects:[at('Shop',48,undefined,[40,48]),at('Blog',null)]}),
  metric('Speed',{subjects:[at('',3)]}),
];

const closed = (html: string, n: number) => card(html,n).split('</summary>')[0]!;
const details = (html: string, n: number) => card(html,n).split('<div class="detail">')[1]!.split('</details></li>')[0]!.split('<ul class="twig')[0]!;
const rows = (html: string) => [...html.matchAll(/<summary><span class="what"><b>([^<]+)/g)].map(match => match[1]);
/** What is in sight, one line to a box: its depth, its name, and its cells. */
function outline(html: string): string[] {
  const tree = html.slice(html.indexOf('<ul class="twig">')).replace(/<div class="detail">[^]*?<\/form><\/details><\/div><\/div><\/details>|<div class="detail">[^]*?<div class="metric-foot">[^]*?<\/div><\/div><\/details>/g,'</details>');
  const lines: string[] = []; let depth = 0;
  for (const [tag,hoped,name] of tree.matchAll(/<ul class="twig( hoped)?">|<\/ul>|<span class="what"><b>([^<]+)/g)) {
    if (tag.startsWith('<ul')) { depth++; if (hoped) lines.push('~'); } else if (tag === '</ul>') depth--; else lines.push('-'.repeat(depth)+name);
  }
  return lines;
}
const aimed = (subject: string, value: number, target: number, state: Standing['state'], common = true): Standing => ({...at(subject,value),state,
  target:{value:target,due:null,words:'w',approved:1,common},distance:Math.abs(target-value)});

it('shows every metric once in one tree under the goal, whatever its branch',()=>{
  const html = show(metrics);
  assert.match(html,/<h2>Safe<\/h2>/);
  assert.equal(html.match(/class="metric-tree/g)!.length,1);
  assert.doesNotMatch(html,/<h3>(?:Useful|Typed values)/);
  for (const n of [0,1,2,3]) assert.equal(html.split(`id="metric-${n}"`).length,2);
  assert.match(closed(html,3),/class="whole"><span class="cell grey"><small class="app">全体<\/small><strong>[^]*3%/,'a value of the whole project stands in no app');
  assert.match(card(html,0),/<p>Safe › Useful<\/p>/,'its branch stays in the details');
  assert.match(show([metrics[0]!,metric('Other',{path:['Else']})]),/<h2>Metrics<\/h2>/,'two goals share no heading');
  assert.doesNotMatch(show(metrics,'Types'),/class="metric-tree/);
});

it('says in a closed box how far each app is from the target',()=>{
  const html = show([
    metric('Renames',{subjects:[aimed('Shop',74.11,90,'missed'),aimed('Blog',95,90,'met')]}),
    metric('Trust',{direction:'down',subjects:[aimed('Shop',0.59,1,'met'),at('Blog',null)]}),
    metric('Wrong',{direction:'down',unit:'件',subjects:[aimed('Shop',3,0,'missed'),{...at('Blog',null),state:'failed',reason:'Not run'}]}),
  ]);
  assert.match(closed(html,0),/目標 90%以上<[^]*cell green"><small class="app">Blog[^]*🟢<\/i> 95%[^]*<small>達成<[^]*cell yellow"><small class="app">Shop<\/small><strong><i aria-hidden="true">🟡<\/i> 74.11%<\/strong><svg[^]*width="74.11"[^]*x1="90"[^]*あと少し · あと 15.9pt</);
  assert.match(closed(html,1),/width="29.50"[^]*x1="50"/,'a share to keep low is drawn against its target, not against 100%');
  assert.match(closed(html,1),/cell grey"><small class="app">Blog<\/small><strong class="none"><i aria-hidden="true">⚪\uFE0F<\/i> 未確定<\/strong><\/span>/);
  assert.match(closed(html,2),/目標 0 件<[^]*3 件<\/strong><small>あと少し · あと 3 件</);
  assert.match(closed(html,2),/未確定/); assert.doesNotMatch(closed(html,2),/<svg|Not run/);
  assert.match(card(html,2),/Not run/);
});

it('gives a column to the apps most metrics measure, the smaller first, and counts the others in the box',()=>{
  const on = (...names: string[]) => names.map(name => ({...at(name,1),denominator:name === 'Big' ? 900 : 10}));
  const html = show([metric('One',{subjects:on('Big','Rare','Small')}),metric('Two',{subjects:on('Big','Small')}),metric('Three',{subjects:on('Big','Small')})]);
  assert.deepEqual([...html.split('class="apps"')[1]!.split('</div>')[0]!.matchAll(/<span>([^<]+)</g)].map(match => match[1]),['Small','Big']);
  assert.match(closed(html,0),/ほか1アプリ/); assert.doesNotMatch(closed(html,0),/Rare/); assert.match(card(html,0),/Rare/);
  const rare = show([metric('One',{subjects:on('Rare')}),metric('Two',{subjects:on('Big','Small')}),metric('Three',{subjects:on('Big','Small')})]);
  assert.equal(closed(rare,0).match(/—<\/strong>/g)!.length,2,'an app the metric was never registered for is not open');
  assert.doesNotMatch(closed(rare,0),/未確定/); assert.match(closed(rare,0),/ほか1アプリ/);
  assert.match(show([metric('One',{subjects:on('A','B','C','D')})]),/cols-3/);
});

it('orders metrics by what is registered, and a met guard comes last',()=>{
  const role = (kind: string) => [{role:'Types',kind,pair:null}];
  const list = [
    metric('Untyped',{direction:'down',departments:role('leading')}),
    metric('Trust',{direction:'down',departments:role('guard'),subjects:[aimed('Shop',0,1,'met')]}),
    metric('Typed',{departments:role('result')}),
    metric('Seen',{direction:'neutral'}),
    metric('Wrong',{direction:'down',departments:role('guard')}),
    metric('Bugs',{departments:role('guard'),hypotheses:['Typed']}),
    metric('False',{direction:'down',departments:role('guard'),subjects:[aimed('Shop',3,0,'missed')]}),
    metric('Renames',{departments:role('result'),hypotheses:['Typed']}),
  ];
  assert.deepEqual(rows(show(list)),['Renames','Typed','Bugs','Untyped','False','Wrong','Trust','Seen'],'Typed stands below the first that hopes for it');
});

it('marks only the largest cause, and tells no breakdown from nothing missing',()=>{
  const html = show(metrics), renames = details(html,0);
  assert.deepEqual([...renames.matchAll(/<li( class="most")?><span>([^<]+)<\/span><svg/g)].map(match => [match[2],!!match[1]]),[['No &lt;type&gt;',true],['Unread',false]]);
  assert.match(renames,/<b>50件 <i>83%<\/i><\/b><small>これだけ直すと 7件改善/);
  assert.match(renames,/これだけ直すと 0件改善/,'a measured zero is said');
  assert.match(renames,/届いていない分はありません/);
  assert.match(card(html,1),/<b>1件 <i>1%未満/);
  assert.match(card(html,1),/内訳は未計測/);
  const typed = details(html,2);
  assert.equal(typed.match(/内訳は未計測/g)!.length,1,'a value nobody measured says so once');
  assert.match(typed,/未計測/);
  assert.doesNotMatch(card(html,3),/内訳は未計測/,'a metric outside the tree owes no breakdown');
});

it('names a cause that several metrics share, and leaves every count with its own metric',()=>{
  assert.doesNotMatch(show(metrics),/class="shared"/,'nothing follows the tree');
  const shared = show(metrics,'Types').split('class="shared"')[1]!.split('</div>')[0]!;
  assert.match(shared,/<b>No &lt;type&gt;<\/b> <a href="#metric-0">Renames<\/a>（Shop 50件）、<a href="#metric-1">Bugs found<\/a>（Shop 1件）/);
  assert.doesNotMatch(shared,/51|Unread|Same type/);
});

it('calls a hoped-for effect a hope, and draws both lines of each subject they share',()=>{
  const renames = card(show(metrics),0).split('class="hopes"')[1]!;
  assert.match(renames,/見込み<\/span> <a href="#metric-2">Typed<\/a>がよくなると、これもよくなるはず/);
  assert.match(renames,/aria-label="Typed Shop の推移"/); assert.match(renames,/aria-label="Renames Shop の推移"/);
  assert.match(renames,/<b>Blog<\/b>[\s\S]*まだ1回分/);
  assert.doesNotMatch(card(show(metrics),1),/class="hopes"/);
  assert.doesNotMatch(show([metrics[0]!]),/class="hopes"/,'a metric out of sight gives no dead link');
});

it('does not call the rest of two breakdowns a shared cause',()=>{
  const rest = (name: string) => metric(name,{path:['Safe'],subjects:[at('Shop',50,[{name:'その他',count:5}])]});
  assert.doesNotMatch(show([rest('One'),rest('Two')],'Types'),/class="shared"/);
});

it('keeps five causes in sight and counts the ones behind the line',()=>{
  const causes = (n: number) => Array.from({length:n},(_,i) => ({name:`C${i+1}`,count:1000*(i+1)}));
  const html = show([metric('Typed',{path:['Safe'],subjects:[at('Shop',50,causes(12))]})]);
  const [sight,behind] = html.split('ほかの原因') as [string,string];
  assert.equal(sight.match(/<b>[\d,]+件 <i>/g)!.length,5); assert.match(sight,/<span>C12<\/span>[\s\S]*12,000件/);
  assert.match(behind,/^ 7種類、28,000件/); assert.equal(behind.match(/<b>[\d,]+件 <i>/g)!.length,7);
  assert.doesNotMatch(show([metric('Typed',{path:['Safe'],subjects:[at('Shop',50,causes(6))]})]),/ほかの原因/,'one more row is shorter than the line that hides it');
});

it('shows observations without an edit target form',()=>{
  const observed=metric('Composition',{direction:'neutral',subjects:[at('Shop',40,undefined,[30,40])]});
  const html=standingsBlock([observed],{now,action:'/b',manage:true});
  assert.match(html,/観測のみ/);
  assert.match(html,/40%/);
  assert.doesNotMatch(html,/目標を編集|目標未設定|name="target"/);
});

it('colours a value by its distance, and nothing without a target or a value',()=>{
  const color = (direction: Followed['direction'], value: number | null, target: number | null, unit = '%') => {
    const state = value === null || target === null ? null : (direction === 'up' ? value >= target : value <= target) ? 'met' as const : 'missed' as const;
    return closed(show([metric('One',{direction,unit,subjects:[state ? aimed('Shop',value!,target!,state) : at('Shop',value)]})]),0).match(/class="cell ?(\w*)"/)![1];
  };
  assert.deepEqual([90,72,71.9].map(value => color('up',value,90)),['green','yellow','red']);
  assert.deepEqual([0,1,5,6].map(value => color('down',value,0,'件')),['green','yellow','yellow','red']);
  assert.deepEqual([1,2,2.1].map(value => color('down',value,1)),['green','yellow','red']);
  assert.deepEqual([color('up',40,null),color('up',null,90)],['grey','grey']);
  assert.equal(color('neutral',40,null),'','an observation has no light');
  assert.doesNotMatch(show(metrics).match(/class="root">[^]*?<\/div><\/div>/)![0],/🟢|🟡|🔴/,'the goal has none either');
  assert.match(show([metric('Far',{subjects:[aimed('Shop',10,90,'missed')]})],'Types'),/🔴 遠い 1[^]*🔴<\/span> 目標まで/,'a department page speaks of the same light');
});

const causes = [{name:'No type',count:50},{name:'B',count:20},{name:'C',count:10},{name:'D',count:6},{name:'E',count:4}];
it('puts a metric under the cause its path names, and folds the small causes without losing a count',()=>{
  const list = [
    metric('Untyped',{direction:'down',unit:'件',path:['Safe','Typed values','No type']}),
    metric('Typed',{path:['Safe','Typed values','No type'],subjects:[at('Shop',50,[{name:'Library',count:9},{name:'Own',count:1}]),at('Blog',50)]}),
    metric('Renames',{path:['Safe','Useful'],hypotheses:['Typed'],subjects:[at('Shop',10,causes),at('Blog',0,[{name:'B',count:3}])]}),
    metric('Bugs',{path:['Safe','Useful'],hypotheses:['Typed'],subjects:[at('Shop',10),at('Blog',10)]}),
  ], html = show(list);
  assert.deepEqual(outline(html),['-Renames','--No type','~','---Typed','----Library','----Own','---Untyped','--B','--C','--ほか2種類','-Bugs']);
  const box = (title: string) => html.split(`<b>${title}</b>`).at(-1)!.split('</div>')[0]!;
  assert.match(box('No type'),/いちばん多い原因[^]*50件 <i>56%[^]*Blog<\/small><strong>0件 <i>0%/);
  assert.match(box('ほか2種類'),/>10件 <i>11%/); assert.doesNotMatch(box('B'),/いちばん/);
  assert.match(html,/点線の先は[^<]*足し算ではありません/);
  assert.doesNotMatch(show([metric('Alone',{})]),/点線/);
});

it('keeps a small cause in sight when a metric stands under it, and folds no single one',()=>{
  const under = (heading: string) => outline(show([metric('Renames',{path:['Safe'],subjects:[at('Shop',10,causes)]}),metric('Typed',{path:['Safe',heading]})]));
  assert.deepEqual(under('E'),['-Renames','--No type','--B','--C','--E','~','---Typed','--D']);
  assert.deepEqual(under('Gone'),['-Typed','-Renames','--No type','--B','--C','--ほか2種類'],'a cause that is no longer named leaves the metric under the goal');
});

it('loses no metric to two that hope for each other',()=>{
  assert.deepEqual(outline(show([metric('One',{hypotheses:['Two']}),metric('Two',{hypotheses:['One']})])),['-Two','~','--One']);
});

it('says whose breakdown it shows when the newest value has none',()=>{
  const earlier = {causes,value:12,measured:now-3*day};
  const html = show([metric('Renames',{path:['Safe'],subjects:[{...at('Shop',10),earlier}]})]);
  assert.match(html,/内訳は前の値のもの（Shop 01\/07 の 12%）/); assert.match(html,/50件/);
  assert.match(details(html,0),/いまの値の内訳は未計測。次は 01\/07 の 12% のときの内訳/);
});
