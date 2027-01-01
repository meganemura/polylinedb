/** Verifies how the Outcomes page shows the pull requests that reached main. */
import { it } from 'node:test';
import assert from 'node:assert/strict';
import { mergedBlock } from '../src/service/ui/merged.ts';

const view = {week:false,order:['Zoo','Apps'],zone:'Asia/Tokyo',href:(role: string)=>'/ui/board?dept='+role};
const empty = {total:0,unknown:0,agents:[],roles:[]};
const text = (html: string) => html.replaceAll(/<[^>]+>/g,' ').replaceAll(/\s+/g,' ').trim();

it('tells a day without a count from a day without a merge',()=>{
  assert.equal(mergedBlock(undefined,view),'','no block where nobody collects the counts');
  assert.match(text(mergedBlock(null,view)),/今日の分はまだ集めていません/);
  const none = text(mergedBlock({checkedAt:Date.UTC(2027,0,1,7),missing:[],today:empty,week:empty},view));
  assert.match(none,/ 0本 今日（日本時間） · 2027-01-01 16:00/);
  assert.doesNotMatch(none,/集めていません|担当不明/);
});

it('keeps the order of the page whatever the counts are, and says what has no known author',()=>{
  const today = {total:9,unknown:2,agents:[{name:'ann',count:1},{name:'bob',count:6}],roles:[{name:'Apps',count:4},{name:'<Gone>',count:2},{name:'Zoo',count:1}]};
  const counts = {checkedAt:Date.UTC(2027,0,1,7),missing:[],today,week:{...today,total:20,unknown:13}};
  const html = mergedBlock(counts,view);
  assert.match(text(html),/9本.*Zoo 1本 Apps 4本 &lt;Gone&gt; 2本 担当不明 2本.*ann 1本 bob 6本/);
  assert.match(html,/href="\/ui\/board\?dept=Zoo"/);
  assert.doesNotMatch(html,/<Gone>|dept=<|dept=&lt;/);
  const half = {...counts,week:{...today,total:20,unknown:10}};
  assert.match(text(mergedBlock(half,{...view,week:true})),/20本 今日までの7日間.*Zoo 1本.*担当不明 10本/);
});

it('shows the total alone while most merged pulls have no known author',()=>{
  const week = {total:20,unknown:11,agents:[{name:'ann',count:9}],roles:[{name:'Zoo',count:9}]};
  const shown = text(mergedBlock({checkedAt:Date.UTC(2027,0,1,7),missing:[],today:empty,week},{...view,week:true}));
  assert.match(shown,/20本 今日までの7日間/);
  assert.doesNotMatch(shown,/Zoo|ann|11本/);
});

it('names the repositories a total lacks',()=>{
  const counts = {checkedAt:Date.UTC(2027,0,1,7),missing:['a/one','b/<two>'],today:{...empty,total:3},week:empty};
  const html = mergedBlock(counts,view);
  assert.match(text(html),/3本.*今日まだ数えられていないリポジトリがあります（a\/one、b\/&lt;two&gt;）/);
  assert.doesNotMatch(text(mergedBlock({...counts,missing:[]},view)),/リポジトリ/);
});
