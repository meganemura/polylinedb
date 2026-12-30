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
