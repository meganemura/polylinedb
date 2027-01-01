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

// What a reader sees: the tags are gone, and the edit form, which a reader does not get, is not there.
const seen = (html: string) => html.replace(/<[^>]+>/g,'').replaceAll('&lt;','<').replaceAll('&gt;','>').replaceAll('&quot;','"').replaceAll('&#39;',"'").replaceAll('&amp;','&');

it('loses nothing a reader could miss, whatever a line starts or ends with',()=>{
  // Each line, and the words that must still be read from it.
  const line = gs.sampledFrom([['0.8.1 を出す'],['1.5倍'],['-5 度'],['>=5'],['#123'],['2**10 と 3**4'],['**重要** です','重要 です'],['- beta','beta'],['> gamma','gamma'],['`code` x','code x'],
    ['```done: 3```','done: 3'],['```',''],['## なぜ','なぜ'],['## 完了条件','完了条件'],['## Other','Other'],['## 終わりの条件（1月5日まで）','終わりの条件（1月5日まで）'],['- [ ] epsilon','epsilon'],['現状',''],['# delta','delta'],['a_b < c & d'],['d55969961038b58e69f0a48e10f924680a42817f'],['']] as string[][]);
  hegel.test(testCase => {
    const lines = testCase.draw(gs.arrays(line,{maxSize:12}));
    const html = page(view(['# Title',...lines.map(([text]) => text)].join('\n')),{role:'reader'});
    const visible = seen(html);
    // Within a code block, punctuation such as paired asterisks is literal.
    const literal = new Set([...html.matchAll(/<pre>([\s\S]*?)<\/pre>/g)].flatMap(match => seen(match[1]!).split('\n')));
    for (const [text,read] of lines) assert.ok(visible.includes(read ?? text!) || literal.has(text!),`${text} of ${JSON.stringify(lines)}`);
  });
});

it('keeps formatting marks literal inside a fenced completion condition',()=>{
  const body = ['# Title','## 完了条件','```','**重要** です','`code` x','```'].join('\n');
  assert.ok(page(view(body),{role:'reader'}).includes('<pre>**重要** です\n`code` x</pre>'));
});

it('reads a mark only where it is one',()=>{
  const why = (text: string) => /<h2[^>]*>背景<\/h2><p[^>]*>([\s\S]*?)<\/p>/.exec(page(view('# T\n\n## 背景\n'+text)))![1];
  for (const text of ['0.8.1 を出す','1.5倍','-5 度','#123','2**10','2**10 と 3**4']) assert.equal(why(text),text);
  assert.equal(why('>=5'),'&gt;=5');
  assert.equal(why('1. a\n5. b'),'1. a\n5. b');
  assert.equal(why('**重要** です'),'<b>重要</b> です');
  assert.equal(written('1. a\n5. b'),'<ol><li value="1">a</li><li value="5">b</li></ol>');
  assert.equal(written('>=5'),'<p>&gt;=5</p>');
  const inOneLine = '```done: 3```\n## 完了条件\n- One';
  assert.deepEqual(sections(inOneLine).parts,[{name:'完了条件',text:'- One'}]);
  assert.match(seen(written('```done: 3```')),/done: 3/);
  assert.deepEqual(sections('```\nnever closed\n## なぜ\nb').parts,[{name:'なぜ',text:'b'}]);
  assert.match(written('https://a.example/?a=1&b=2'),/href="https:\/\/a\.example\/\?a=1&amp;b=2"/);
});

it('says when a done issue was closed and by whom',()=>{
  assert.match(page(view('# T',{},{status:'closed',closed_at:at,closed_by:'a'})),/<dt>完了<\/dt><dd><time[^>]*>[^<]+<\/time>　Ann<\/dd>/);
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
  assert.match(page(view(body)),/完了条件<small class="own">終わりの条件<\/small><small>1 \/ 2<\/small>/);
  const loose = page(view('# T\n\n## 終わりの条件\n- One\n- Two'));
  assert.match(loose,/>完了条件<small class="own">終わりの条件<\/small><\/h2>/); assert.match(page(view("# T\n\n## 完了条件\n- One")),/>完了条件<\/h2>/); assert.doesNotMatch(loose,/class="checks"/);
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
