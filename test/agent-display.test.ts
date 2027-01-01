import assert from 'node:assert/strict';
import test from 'node:test';
import { agentDisplay, agentFace, agentMenu, crew, roster } from '../src/service/ui/roster.ts';

test('board and roster use explicit signals and a shared activity cutoff', () => {
  const current = { last_check: 100, task: 'check a change' };
  assert.equal(agentDisplay(current, 100).state, 'working');
  assert.equal(agentDisplay(current, 101).state, 'offline');
  assert.equal(agentDisplay({ ...current, task: '   ' }, 100).state, 'idle');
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

test('the roster is sorted by state, then product, then name', () => {
  const agents = [['b-claude','claude','Work'],['a-grok','grok','Work'],['z-codex','codex','Work'],['a-claude','claude','Work'],['c-idle','claude',''],['d-other','cursor','Work'],['e-rest','claude',null]]
    .map(([name,kind,task]) => ({name,kind,last_check:100,task,...(task === null ? {standby:'休止中：使用量'} : {})}));
  const order = (list: typeof agents) => [...roster({agents:list,looks:new Map(list.map(a=>[a.name,{kind:a.kind}]))} as unknown as Parameters<typeof roster>[0],'demo',undefined,100)
    .matchAll(/<a class="face-link"[^>]* aria-label="([^ ]+) · /g)].map(match => match[1]);
  const expected = ['a-claude','b-claude','z-codex','a-grok','d-other','c-idle','e-rest'];
  assert.deepEqual(order(agents),expected);
  assert.deepEqual(order([...agents].reverse()),expected);
});

test('each mission lists its own agents and the menu lists all of them by product', () => {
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

  const menu = agentMenu(board,'demo','Asia/Tokyo','new',100);
  assert.deepEqual([...menu.matchAll(/<h3[^>]*>([^<]+) <small>(x\d+)/g)].map(match => match[1]+match[2]),['Claudex3','Codexx1','oddx1']);
  // The newest comes first, and a paused agent comes last whenever it started.
  assert.deepEqual([...menu.matchAll(/<b>([^<]+)<\/b>/g)].map(match => match[1]),['new','old','rest','helper','&lt;x&gt;']);
  assert.match(menu,/<small>Build · 作業中<\/small><time>1970-01-01 09:00<\/time>/);
  assert.match(menu,/<small>Below · 作業中<\/small><time><\/time>/);
  assert.match(menu,/<li class="resting"><a[^>]*agent=rest"/);
  assert.match(menu,/agent=new" aria-current="page"/);
  assert.match(menu,/No department · 作業中/);
});
