/** Verifies the issue page beside the board: which text goes into the panels, that nothing of the body is lost, and what a reader may not do. */
import { it } from 'node:test';
import assert from 'node:assert/strict';
import * as hegel from '@hegeldev/hegel';
import * as gs from '@hegeldev/hegel/generators';
import { gist, sections, written } from '../src/service/ui/issue.ts';
import { issuePage } from '../src/service/ui/pages.ts';

const now = Date.parse('2027-01-01T08:00:00Z');
const at = new Date(now).toISOString();
const view = (body: string, more: Record<string,unknown> = {}, issue: Record<string,unknown> = {}) => ({
  issue:{id:'app-1',tool:'app',project:'team/app',body,status:'open',type:'task',priority:1,labels:['repo:team/web','ready'],versions:{status:1,body:1,priority:1,labels:1,type:1},
    created_at:at,created_by:'a',updated_at:at,updated_by:'a',closed_at:null,closed_by:null,...issue},
  comments:[],claim:{state:'never_claimed'},blockers:[],dependencyRevision:0,landOrder:{revision:0,after:[],before:[]},parent:null,children:[],moreChildren:false,items:[],discoveredFrom:null,discovered:[],...more});
const viewer = {now:now/1000,role:'human',dispatch:'hidden',labels:new Map([['a','Ann']]),actor:{id:'a'},boardAvailable:true,roomsAvailable:true,owner:[]};
const page = (shown: unknown, more: Record<string,unknown> = {}, department: string | null = 'Build') => {
  const html = issuePage(shown as never,{...viewer,...more} as never,{today:0,stuck:0},'','',[],department);
  return html.slice(html.indexOf('<main'));
};

it('answers what, why, where it stands and what comes next, whatever heading the writer used',()=>{
  const html = page(view('# Title\n\nFirst words.\n\n## なぜ（1月）\nBecause.\n\n## 今の状態\nHalf done.\n\n## 次の1手\nShip it.\n\n## 守ること\nNo Python.'));
  for (const [name,text] of [['概要','First words.'],['背景','Because.'],['現状','Half done.'],['次のステップ','Ship it.']]) assert.ok(html.includes(`>${name}<`) && html.includes(`>${text}</p>`),name);
  assert.match(html,/<summary>[\s\S]{0,300}<span>守ること<\/span>/);
  assert.match(html,/部署 <b>Build<\/b>/); assert.match(html,/リポジトリ <b>web<\/b>/); assert.match(html,/優先度 <b>P1<\/b>/);
  assert.doesNotMatch(html,/>Tool</);
});

it('loses no line of a body, whatever its headings are',()=>{
  const word = gs.sampledFrom(['alpha','- beta','## なぜ','## Other','次のステップ','```','> gamma','# delta','','1. epsilon']);
  hegel.test(testCase => {
    const words = testCase.draw(gs.arrays(word,{maxSize:12})).map((text,index) => text && !/^(次|```)/.test(text) ? `${text} ${index}x` : text);
    const html = page(view(['# Title',...words].join('\n')));
    for (const text of words) { const mark = /\d+x$/.exec(text)?.[0]; if (mark) assert.ok(html.slice(0,html.indexOf('<textarea id="eb"')).includes(mark),`${mark} of ${JSON.stringify(words)}`); }
  });
});

it('keeps headings inside a code block as text, and escapes what it formats',()=>{
  assert.deepEqual(sections('a\n```\n## not a heading\n```\n## なぜ\nb').parts,[{name:'なぜ',text:'b'}]);
  assert.equal(written('- `<b>`\n- **x** <i>'),'<ul><li><code>&lt;b&gt;</code></li><li><b>x</b> &lt;i&gt;</li></ul>');
  assert.match(written('see https://a.example/x?y=1。'),/<a href="https:\/\/a\.example\/x\?y=1">https:\/\/a\.example\/x\?y=1<\/a>。/);
  assert.doesNotMatch(written('"javascript:alert(1)" <script>'),/<script|href/);
});

it('cuts a long panel at the end of a sentence and keeps the whole text below',()=>{
  const long = 'これは一文目です。'.repeat(30);
  const short = gist(long);
  assert.ok(short.cut && short.text.length<=120 && short.text.endsWith('。'));
  const html = page(view('# T\n\n## 背景\n'+long));
  assert.match(html,/<span>背景<\/span>/); assert.ok(html.includes(long));
});

it('counts conditions only where something says which are met',()=>{
  const body = '# T\n\n## 終わりの条件\n- [x] One\n- [ ] Two';
  assert.match(page(view(body)),/完了条件<small>1 \/ 2<\/small>/);
  const loose = page(view('# T\n\n## 終わりの条件\n- One\n- Two'));
  assert.match(loose,/>完了条件<\/h2>/); assert.doesNotMatch(loose,/class="checks"/);
  const check = (n: number, state: string) => ({n,kind:'check',text:`Check ${n}`,state,options:null,recommended:null,answer:null,note:null,created_by:'a',resolved_by:null});
  assert.match(page(view(body,{items:[check(1,'met'),check(2,'open'),check(3,'withdrawn')]})),/完了条件<small>1 \/ 2<\/small>/);
});

it('says one state, and lets what waits for the owner win',()=>{
  const state = (more: object, issue: object = {}) => /class="state \w+">([^<]+)</.exec(page(view('# T',more as never,issue as never)))![1];
  assert.equal(state({}),'未着手');
  assert.equal(state({},{status:'in_progress'}),'作業中');
  assert.equal(state({blockers:[{id:'app-2',status:'open'}]}),'ブロック中');
  assert.equal(state({blockers:[{id:'app-2',status:'open'}]},{labels:['owner-decision']}),'要対応');
  assert.equal(state({},{status:'closed',labels:['owner-decision']}),'完了');
});

it('lists the newest comments first, folds older ones, and gives a reader no form',()=>{
  const comments = Array.from({length:14},(_,n) => ({id:`c${n}`,issue_id:'app-1',body:`Note ${n}.`,created_at:at,created_by:'a',version:1,updated_at:null,handle:n ? null : 'maker',stars:0}));
  const html = page(view('# T',{comments}));
  assert.ok(html.indexOf('Note 13.')<html.indexOf('Note 12.'));
  assert.ok(html.indexOf('以前の履歴 2件')<html.indexOf('Note 1.'));
  assert.match(html,/>maker<\/b>/); assert.match(html,/action="\/ui\/i\/app-1\/comment"/); assert.match(html,/comment-edit/);
  const read = page(view('# T',{comments}),{role:'reader'});
  assert.doesNotMatch(read,/<form|コメントする/);
});
