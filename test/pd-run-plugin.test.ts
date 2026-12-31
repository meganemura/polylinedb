import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

test('the repository marketplace loads the team skills under the polylinedb namespace', () => {
  const read = (path: string) => readFileSync(new URL('../' + path, import.meta.url),'utf8');
  const catalog = JSON.parse(read('.claude-plugin/marketplace.json'));
  const plugin = JSON.parse(read('.claude-plugin/plugin.json'));
  assert.equal(catalog.plugins[0].source, './');
  assert.equal(catalog.plugins[0].name, plugin.name);
  assert.equal(plugin.name, 'polylinedb');
  for (const name of ['polylinedb','pd-run','pd-reorganize']) {
    const skill = read('skills/' + name + '/SKILL.md');
    assert.ok(skill.startsWith('---\nname: ' + name + '\n'));
    assert.ok(skill.includes('/polylinedb:pd-run'));
  }
  assert.ok(read('docs/agent-rooms.md').includes('/plugin install ' + plugin.name + '@' + catalog.name));
});

test('all entry paths verify the current session title before work', () => {
  const skill = readFileSync(new URL('../skills/pd-run/SKILL.md', import.meta.url),'utf8');
  assert.ok(Buffer.byteLength(skill) <= 25208, "Keep optional procedures out of the startup path");
  const lines = skill.replace(/\s+/g,' ');
  assert.match(lines,/On relief, run step 5 immediately after registration/);
  assert.match(lines,/rename_to\. On success run step 5 with the returned agent/);
  assert.match(lines,/run step 5 with agent.name before Work/);
  assert.match(lines,/Run step 5 immediately after registration, before joining or waiting/);
  assert.match(lines,/deferred tools.*already matches, skip the write/);
  assert.match(lines,/codex_app__set_thread_title.*Omitting .threadId.*current thread/);
  assert.match(lines,/name once, then continue.*startup or rename report/);
  assert.match(skill,/^6\. Make the mission/m);
});
