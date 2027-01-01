/** Verifies the metrics as a tree: what stands under which heading, what a breakdown says, and that a hope never reads as a sum. */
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
const card = (html: string, n: number) => html.split(`<li id="metric-${n}">`)[1]!.split(/<li id="metric-|<li class="head">/)[0]!;

const metrics = [
  metric('Renames',{path:['Safe','Useful'],hypotheses:['Typed'],subjects:[at('Shop',40,[{name:'Unread',count:10,freed:0},{name:'No <type>',count:50,freed:7}],[30,40]),at('Blog',90,[])]}),
  metric('Bugs found',{path:['Safe','Useful'],subjects:[at('Shop',20,[{name:'No <type>',count:1},{name:'Same type',count:999}]),at('Blog',10)]}),
  metric('Typed',{path:['Safe','Typed values'],subjects:[at('Shop',48,undefined,[40,48]),at('Blog',null)]}),
  metric('Speed',{subjects:[at('',3)]}),
];

it('puts each metric under its headings once, and one without a place after the tree',()=>{
  const html = show(metrics);
  assert.deepEqual([...html.matchAll(/<h3>([^<]+)<\/h3><ul>/g)].map(match => match[1]),['いくつかの指標に共通する原因','Safe','Useful','Typed values']);
  for (const n of [0,1,2,3]) assert.equal(html.split(`id="metric-${n}"`).length,2);
  assert.ok(html.indexOf('ツリーに入っていない指標')<html.indexOf('id="metric-3"') && html.indexOf('id="metric-2"')<html.indexOf('ツリーに入っていない指標'));
  const flat = show([metrics[3]!]);
  assert.doesNotMatch(flat,/metric-tree"|ツリーに/);
  assert.doesNotMatch(show(metrics,'Types'),/class="metric-tree"/);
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
