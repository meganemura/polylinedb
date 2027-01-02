/** Verifies the metrics as one table: which rows and columns it has, what a closed row says, what a breakdown says, and that a hope never reads as a sum. */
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
const rows = (html: string) => [...html.matchAll(/<summary><span class="what"><b>([^<]+)/g)].map(match => match[1]);
const aimed = (subject: string, value: number, target: number, state: Standing['state'], common = true): Standing => ({...at(subject,value),state,
  target:{value:target,due:null,words:'w',approved:1,common},distance:Math.abs(target-value)});

it('shows every metric once in one table under the goal, whatever its branch',()=>{
  const html = show(metrics);
  assert.match(html,/<h2>Safe<\/h2>/);
  assert.equal(html.match(/class="metric-table/g)!.length,1);
  assert.doesNotMatch(html,/<h3>(?:Useful|Typed values)/);
  for (const n of [0,1,2,3]) assert.equal(html.split(`id="metric-${n}"`).length,2);
  assert.match(closed(html,3),/class="whole"><span class="cell"><small class="app">全体<\/small><strong>3%/,'a value of the whole project stands in no app');
  assert.match(card(html,0),/<p>Safe › Useful<\/p>/,'its branch stays in the details');
  assert.match(show([metrics[0]!,metric('Other',{path:['Else']})]),/<h2>Metrics<\/h2>/,'two goals share no heading');
  assert.doesNotMatch(show(metrics,'Types'),/class="metric-table/);
});

it('says in a closed row how far each app is from the target',()=>{
  const html = show([
    metric('Renames',{subjects:[aimed('Shop',74.11,90,'missed'),aimed('Blog',95,90,'met')]}),
    metric('Trust',{direction:'down',subjects:[aimed('Shop',0.59,1,'met'),at('Blog',null)]}),
    metric('Wrong',{direction:'down',unit:'件',subjects:[aimed('Shop',3,0,'missed'),{...at('Blog',null),state:'failed',reason:'Not run'}]}),
  ]);
  assert.match(closed(html,0),/目標 90%以上<[^]*Blog[^]*🟢 達成[^]*Shop<\/small><strong>74.11%<\/strong><svg[^]*width="74.11"[^]*x1="90"[^]*🟡 あと 15.9pt</);
  assert.match(closed(html,1),/width="29.50"[^]*x1="50"/,'a share to keep low is drawn against its target, not against 100%');
  assert.match(closed(html,1),/Blog<\/small><strong class="none">未確定<\/strong><\/span>/);
  assert.match(closed(html,2),/目標 0 件<[^]*3 件<\/strong><small>🟡 あと 3 件</);
  assert.match(closed(html,2),/未確定/); assert.doesNotMatch(closed(html,2),/<svg|Not run/);
  assert.match(card(html,2),/Not run/);
});

it('gives a column to the apps most metrics measure, the smaller first, and counts the others in the row',()=>{
  const on = (...names: string[]) => names.map(name => ({...at(name,1),denominator:name === 'Big' ? 900 : 10}));
  const html = show([metric('One',{subjects:on('Big','Rare','Small')}),metric('Two',{subjects:on('Big','Small')}),metric('Three',{subjects:on('Big','Small')})]);
  assert.deepEqual([...html.split('class="apps"')[1]!.split('</div>')[0]!.matchAll(/<span>([^<]+)</g)].map(match => match[1]),['Small','Big']);
  assert.match(closed(html,0),/ほか1アプリ/); assert.doesNotMatch(closed(html,0),/Rare/); assert.match(card(html,0),/Rare/);
  const rare = show([metric('One',{subjects:on('Rare')}),metric('Two',{subjects:on('Big','Small')}),metric('Three',{subjects:on('Big','Small')})]);
  assert.equal(closed(rare,0).match(/—<\/strong>/g)!.length,2,'an app the metric was never registered for is not open');
  assert.doesNotMatch(closed(rare,0),/未確定/); assert.match(closed(rare,0),/ほか1アプリ/);
  assert.match(show([metric('One',{subjects:on('A','B','C','D')})]),/cols-3/);
});

it('orders rows by what is registered, and a met guard comes last',()=>{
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
  assert.deepEqual(rows(show(list)),['Renames','Typed','Bugs','Untyped','False','Wrong','Trust','Seen']);
});

it('marks only the largest cause, and tells no breakdown from nothing missing',()=>{
  const html = show(metrics), renames = card(html,0);
  assert.deepEqual([...renames.matchAll(/<li( class="most")?><span>([^<]+)<\/span><svg/g)].map(match => [match[2],!!match[1]]),[['No &lt;type&gt;',true],['Unread',false]]);
  assert.match(renames,/<b>50件 <i>83%<\/i><\/b><small>これだけ直すと 7件改善/);
  assert.match(renames,/これだけ直すと 0件改善/,'a measured zero is said');
  assert.match(renames,/届いていない分はありません/);
  assert.match(card(html,1),/<b>1件 <i>1%未満/);
  assert.match(card(html,1),/内訳は未計測/);
  const typed = card(html,2);
  assert.equal(typed.match(/内訳は未計測/g)!.length,1,'a value nobody measured says so once');
  assert.match(typed,/未計測/);
  assert.doesNotMatch(card(html,3),/内訳は未計測/,'a metric outside the tree owes no breakdown');
});

it('names a cause that several metrics share, and leaves every count with its own metric',()=>{
  const shared = show(metrics).split('class="shared"')[1]!.split('</div>')[0]!;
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
  assert.doesNotMatch(show([rest('One'),rest('Two')]),/class="shared"/);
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
