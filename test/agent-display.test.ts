import assert from 'node:assert/strict';
import test from 'node:test';
import { agentDisplay, agentFace, roster } from '../src/service/ui/roster.ts';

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
    .matchAll(/ title="([^ ]+) · /g)].map(match => match[1]);
  const expected = ['a-claude','b-claude','z-codex','a-grok','d-other','c-idle','e-rest'];
  assert.deepEqual(order(agents),expected);
  assert.deepEqual(order([...agents].reverse()),expected);
});
