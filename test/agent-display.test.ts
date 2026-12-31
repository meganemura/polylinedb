import assert from 'node:assert/strict';
import test from 'node:test';
import { agentDisplay, agentFace } from '../src/service/ui/roster.ts';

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
