import { runGuide, guideNames } from '../src/records/rooms/run-guide.ts';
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

test('all entry paths verify the current session title before work', async () => {
  const skill = (await runGuide('start','codex')).body!;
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

test('pd-run keeps specialist procedures reachable on demand',async()=>{
  const entry=(await runGuide('start','codex')).body!;
  assert.match(entry,/urgency=now and mention each recipient/);
  for(const [name,term] of Object.entries({
    context:'removed_practices',delivery:'unstarted_seconds',discover:'next_projects_after',
    finish:'Never force-push',forum:'premise_version',staffing:'team_reorganize',transitions:'team_relief',
  })){
    assert.ok(entry.includes('guide='+name));
    assert.ok(guideNames.includes(name));
    assert.ok((await runGuide(name)).body!.includes(term),term);
  }
});

test('handoff guidance checks earlier holders and recovers already-read requests',async()=>{
  const read = async (name:string)=>(await runGuide(name)).body!.replace(/\s+/g,' ');
  assert.match(await read('transitions'),/earlier holders of the same role.*Do not retire anyone on that basis/);
  assert.match(await read('delivery'),/already-read requests.*pd_run.*next_requests_after with requests_after.*id, writer, state/);
});

test('guide reads are independent of rooms, scoped to page and host, and cacheable',async()=>{
  const { executeRoomTool } = await import('../src/records/rooms/tools.ts');
  const db={batch:async()=>{throw Error('Guide must not access project data')}};
  const call=(fields:Record<string,string>)=>executeRoomTool(db,'owner','pd_run',{
    session_id:crypto.randomUUID(),guide:'start',kind:'codex',...fields,
  }) as Promise<{page:string;version:string;body?:string}>;
  const first=await call({});
  assert.match(first.body!,/## Authority/);
  assert.deepEqual(await call({known_version:first.version}),{page:'start',version:first.version,unchanged:true});
  for(const kind of ['grok','antigravity','claude']){
    const other=await call({kind,known_version:first.version});
    assert.doesNotMatch(other.body!,/codex_app__/);
    assert.match(other.body!,/## Authority/);
  }
  const ref=await call({guide:'delivery',known_version:first.version});
  assert.match(ref.body!,/unstarted_seconds/);
  assert.doesNotMatch(ref.body!,/## Authority/);
  await assert.rejects(call({guide:'constructor'}));
  await assert.rejects(call({project:'unrelated'}));
});

test('a stale tool list still gets a guide attempt and a resume-only fallback',()=>{
  const entry=readFileSync(new URL('../skills/pd-run/SKILL.md',import.meta.url),'utf8');
  assert.ok(Buffer.byteLength(entry)<=950);
  const text=entry.replace(/\s+/g,' ');
  assert.match(text,/guide=start once even if unlisted.*schema rejects the guide/);
  assert.match(text,/saved project and session_id via pd_run, without guide or entry/);
  assert.match(text,/honor stops.*Never register a replacement/);
  assert.match(text,/denied access, report and stop/);
});

test('resuming a member restores the mission and separates ticket waits from goal completion', async () => {
  const previous = '1e750ae1ef3145cdb0f162fe';
  const start = await runGuide('start', 'codex', previous);
  assert.notEqual(start.version, previous);
  const text = start.body!.replace(/\s+/g, ' ');
  assert.match(text, /members and leaders alike.*Keep an active mission goal/);
  assert.match(text, /absent, completed or limited to one ticket, repeat step 6.*without reconfirming/);
  assert.match(text, /Only role pause, retirement or replacement ends this goal/);
  assert.match(text, /owner, review or CI.*take the next ready role task in the same turn/);
  assert.match(text, /wake condition once and leave the mission goal active, then end the turn/);
  const handoff = (await runGuide('transitions')).body!.replace(/\s+/g, ' ');
  assert.match(handoff, /mission as the session goal.*First task:.*Continue.*pause, retirement or replacement/);
});
