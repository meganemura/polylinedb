import assert from 'node:assert/strict';
import test from 'node:test';
import { agentDisplay, agentFace, agentList, cardFaces, crew, roster } from '../src/service/ui/roster.ts';
import { readdirSync, readFileSync } from 'node:fs';
import { faceSvg, states } from '../src/faces/index.ts';
import { rosterStyles } from '../src/service/ui/panel.ts';

test('board and roster use explicit signals and a shared activity cutoff', () => {
  const current = { last_check: 100, task: 'check a change' };
  assert.equal(agentDisplay(current, 100).state, 'working');
  assert.equal(agentDisplay(current, 101).state, 'offline');
  for (const task of ['   ', '', null]) assert.deepEqual(agentDisplay({ ...current, task }, 100), { state: 'idle', label: '記入なし' });
  assert.equal(agentDisplay({ ...current, blocker: '部署内：相談' }, 100).state, 'thinking');
  assert.equal(agentDisplay({ ...current, blocker: '部署内：相談' }, 101).state, 'offline');
  assert.equal(agentDisplay({ ...current, task: 'オーナー確認：相談' }, 100).state, 'working');
  for (const blocker of ['オーナー確認：相談', 'オーナー確認:相談']) {
    assert.equal(agentDisplay({ ...current, blocker }, 101).state, 'offline');
    const display = agentDisplay({ ...current, blocker }, 100);
    assert.equal(display.state, 'waiting');
    const faces = ([16,24] as const).map(size => agentFace('member', display, size));
    const color = (svg: string) => svg.match(/<rect[^>]*fill="([^"]+)"/)![1];
    assert.equal(color(faces[0]), color(faces[1]));
    assert.match(faces[0], /:hover>g/);
    assert.doesNotMatch(faces[1], /:hover>g/);
  }
});

test('the roster is sorted by what they do, then product, then name', () => {
  const agents = [['b-claude','claude','Work'],['a-grok','grok','Work'],['z-codex','codex','Work'],['a-claude','claude','Work'],['c-idle','claude',''],['d-other','cursor','Work'],['e-rest','claude',null]]
    .map(([name,kind,task]) => ({name,kind,last_check:100,task,...(task === null ? {standby:'休止中：使用量'} : {})}));
  const order = (list: typeof agents) => [...roster({agents:list,looks:new Map(list.map(a=>[a.name,{kind:a.kind}]))} as unknown as Parameters<typeof roster>[0],'demo',undefined,100)
    .matchAll(/<a class="face-link[^"]*"[^>]* aria-label="([^ ]+) · /g)].map(match => match[1]);
  const expected = ['a-claude','b-claude','z-codex','a-grok','d-other','c-idle','e-rest'];
  assert.deepEqual(order(agents),expected);
  assert.deepEqual(order([...agents].reverse()),expected);
});

test('the header groups agents by what they wait for, as they wrote it', () => {
  const agents = ([['busy',{task:'Work'}],['call',{standby:'呼ばれ待ち：claude-pd'}],['lead',{standby:'司令室：次の依頼'}],['ci',{standby:'結果待ち：CI'}],
    ['owner',{standby:'オーナーのみ：公開'}],['free',{standby:'手空き：終わりました'}],['old',{standby:'CI を待っています'}],['gone',{task:'Work',last_check:1}],
    ['silent',{task:''}],['never',{task:null}],['asked',{task:'',blocker:'部署内：相談'}]] as const)
    .map(([name,rest]) => ({name,kind:'claude',last_check:100,...rest}));
  const html = roster({agents,looks:new Map()} as unknown as Parameters<typeof roster>[0],'demo',undefined,100);
  const shown = html.split('<span class="roster-group').slice(1).map(part => [part.match(/<b>(x\d+)<\/b> ([^<]+)/)!.slice(1).join(' '),...[...part.matchAll(/aria-label="([^ ]+) · ([^ "]+)/g)].map(match => match[1]+' '+match[2])]);
  assert.deepEqual(shown,[['x1 Working','busy 作業中'],['x1 Waiting for you','owner オーナー確認待ち'],['x3 Waiting','asked 回答待ち','ci 結果待ち','old 待機中'],
    ['x2 No task given','never 記入なし','silent 記入なし'],
    ['x2 On call','call 呼び出し待ち','lead 呼び出し待ち'],['x1 Free','free 空き'],['x1 Not seen','gone 未確認']]);
  assert.deepEqual([...html.matchAll(/class="face-link still"[^>]*agent=(\w+)/g)].map(match => match[1]),['asked','ci','old','never','silent','call','lead','free','gone']);
});

test('each mission lists its own agents and the list shows all of them by product', () => {
  const at = (name: string, kind: string, seen?: number, standby?: string) => ({ name, kind, seen, standby: standby ?? null, last_check: 200, task: 'Build' });
  const agents = [at('old','claude',1_000), at('new','claude',2_000), at('rest','claude',3_000,'休止中：usage'), at('helper','codex'), at('<x>','odd')];
  const board = { agents, looks: new Map(agents.map(a => [a.name, { kind: a.kind, seen: a.seen }])),
    roles: [{ role: 'Build', leader: 'old' }, { role: 'Below', leader: null }],
    members: [...['old','new','rest'].map(name => ({ name, role: 'Build' })), { name: 'helper', role: 'Below' }] } as unknown as Parameters<typeof crew>[0];

  const own = crew(board,'demo','Build',100);
  assert.match(own,/<b>x2<\/b> Agents[^]*resting"><span class="roster-count"><b>x1<\/b> Paused/);
  assert.match(own,/title="作業中&#10;Claude&#10;old&#10;リーダー" aria-label="old · リーダー · 作業中 · Claude"/);
  assert.match(own,/title="作業中&#10;Claude&#10;new" /);
  assert.doesNotMatch(own,/helper/);
  assert.match(crew(board,'demo','Nobody',100),/<b>x0<\/b> Agents/);

  const menu = agentList(board,'demo','Asia/Tokyo',100);
  assert.deepEqual([...menu.matchAll(/<h2>([^<]+) <small>(x\d+)/g)].map(match => match[1]+match[2]),['Claudex3','Codexx1','oddx1']);
  // The newest comes first, and a paused agent comes last whenever it started.
  assert.deepEqual([...menu.matchAll(/<b>([^<]+)<\/b>/g)].map(match => match[1]),['new','old','rest','helper','&lt;x&gt;']);
  assert.match(menu,/>Build<\/span><span class="state">作業中<\/span><span class="doing">Build<\/span><small>first seen 1970-01-01 09:00<\/small>/);
  assert.match(menu,/>Below<\/span>[^]*?<small><\/small>/);
  assert.match(menu,/<li class="resting"><a[^>]*agent=rest"/);
  // Its own words stand without the prefix that only chose the state.
  assert.match(menu,/休止中<\/span><span class="doing">usage<\/span>/);
  assert.match(menu,/>No department<\/span>/);

  const card = cardFaces(board,[...agents,at('ci','codex',1,'結果待ち：CI')] as unknown as Parameters<typeof cardFaces>[1],'rest',100);
  assert.deepEqual([...card.matchAll(/class="faces( \w+)?"><span class="roster-count"><b>(x\d+)<\/b> ([^<]+)/g)].map(match => [match[1],match[2],match[3]]),
    [[' on','x4','Working'],[undefined,'x1','Waiting'],[' resting','x1','Paused']]);
  // The leader stays marked in whichever row it stands.
  assert.match(card,/★<\/span><span class="face-name" aria-hidden="true">rest</);
  assert.equal(card.split('★').length,2);
});

test('no colored bar stands on the left of a box', () => {
  const folder = new URL('../src/service/ui/',import.meta.url);
  // These lines draw a tree or a time line, not the edge of a box.
  const lines = ['.org li li:after','.outcome-tree>li>ul,.outcome-tree li li>ul','.context-links ul ul','.metric-tree .twig>li:not(:last-child):after','.metric-tree .twig>li:not(:last-child):before','.tl'];
  for (const file of readdirSync(folder)) {
    const css = readFileSync(new URL(file,folder),'utf8');
    for (const [,selector,rule] of css.matchAll(/([^{}\n]+)\{([^{}\n]*)\}/g)) {
      assert.doesNotMatch(rule!,/inset [1-9]\d*px 0/,file+' '+selector);
      if (/border-(?:left|inline-start)(?:-width|-color)?:(?!0)/.test(rule!)) assert.ok(lines.includes(selector!),file+' '+selector);
    }
  }
});

test('the ground below a face keeps its color in every state', () => {
  for (const state of states) for (const motion of ['auto','hover','off'] as const) {
    const svg = faceSvg({name:'one',kind:'claude',state,motion});
    assert.doesNotMatch(svg.slice(0,svg.indexOf('>')),/opacity/,state);
    assert.match(svg,/<path d="M6 48h36v6h-36z" fill="#d97757"><\/path><\/?(?:g|svg)/,state);
  }
  // A page fades the group that holds the face, never the whole drawing.
  assert.doesNotMatch(rosterStyles,/\.(?:still|resting)[^{}]* svg\{/);
});
