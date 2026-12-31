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
  assert.ok(Buffer.byteLength(skill) <= 12500, "Keep optional procedures out of the startup path");
  const lines = skill.replace(/\s+/g,' ');
  assert.match(lines,/read_at is null.*inbox before request_update/);
  assert.match(lines,/On relief, run step 5 immediately after registration/);
  assert.match(lines,/rename_to\. On success run step 5 with the returned agent/);
  assert.match(lines,/run step 5 with agent.name before Work/);
  assert.match(lines,/Run step 5 immediately after registration, before joining or waiting/);
  assert.match(lines,/deferred tools.*already matches, skip the write/);
  assert.match(lines,/codex_app__set_thread_title.*Omitting .threadId.*current thread/);
  assert.match(lines,/name once, then continue.*startup or rename report/);
  assert.match(skill,/^6\. Make the mission/m);
});

test('pd-run keeps specialist procedures reachable on demand',()=>{
  const base=new URL('../skills/pd-run/',import.meta.url);
  const entry=readFileSync(new URL('SKILL.md',base),'utf8');
  assert.match(entry,/urgency=now and mention each recipient/);
  for(const [name,term] of Object.entries({
    context:'removed_practices',delivery:'unstarted_seconds',discover:'next_projects_after',
    finish:'Never force-push',forum:'premise_version',staffing:'team_reorganize',transitions:'team_relief',
  })){
    const path='references/'+name+'.md';
    assert.ok(entry.includes(']('+path+')'),path);
    assert.ok(readFileSync(new URL(path,base),'utf8').includes(term),term);
  }
});

test('handoff guidance checks earlier holders and recovers already-read requests',()=>{
  const read = (name:string)=>readFileSync(new URL('../skills/pd-run/references/'+name+'.md',import.meta.url),'utf8').replace(/\s+/g,' ');
  assert.match(read('transitions'),/earlier holders of the same role.*Do not retire anyone on that basis/);
  assert.match(read('delivery'),/already-read requests.*pd_run.*next_requests_after with requests_after.*id, writer, state/);
});
