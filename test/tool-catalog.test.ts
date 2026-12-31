import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { catalog, countHidden } from '../src/service/tool-catalog.ts';

test('discovery changes neither the registry nor permissions', () => {
  const tools = [{name:'show'},{name:'posts'}];
  const url = 'https://example.org/mcp';
  assert.deepEqual(catalog(url,tools),[tools[0]]);
  assert.deepEqual(catalog(url+'?tools=all',tools),tools);
  assert.deepEqual(catalog(url+'?tools=all',[tools[0]!]),[tools[0]]);
  assert.deepEqual(catalog(url+'?tools=anything',tools),[tools[0]]);
});

test('read-only image bindings only replace one management tool', () => {
  const available = ['team_leader_set','team_close_role','team_return','image_list','image_get'].map(name=>({name}));
  assert.deepEqual(catalog('https://example.org/mcp',available).map(t=>t.name),
    ['team_close_role','team_return','image_get']);
});

test('only hidden names contribute to daily usage and no request data is stored', async t => {
  const db = new DatabaseSync(':memory:');
  t.after(()=>db.close());
  db.exec(readFileSync(new URL('../migrations/tool-usage.sql',import.meta.url),'utf8'));
  const binding = {
    prepare(sql:string) {
      const make = (params:(string|number|null)[]) => ({
        bind:(...values:(string|number|null)[])=>make(values),
        all:async()=>({success:true,results:db.prepare(sql).all(...params)}),
      });
      return make([]);
    },
    async batch():Promise<never> { throw Error('unexpected batch'); },
  };
  for (const name of ['post','show','post','posts']) await countHidden(binding,name);
  const images = [{name:'image_get'}];
  await countHidden(binding,'image_get',images);
  await countHidden(binding,'team_leader_set',images);
  const rows = db.prepare('SELECT * FROM hidden_tool_usage ORDER BY tool').all();
  assert.deepEqual(rows.map(r=>[r.tool,r.calls]),[['post',2],['posts',1],['team_leader_set',1]]);
  assert.deepEqual(Object.keys(rows[0]),['day','tool','calls']);
  assert.match(String(rows[0].day),/^\d{4}-\d{2}-\d{2}$/);
  db.exec('DROP TABLE hidden_tool_usage');
  const warn = t.mock.method(console,'warn',()=>{});
  await countHidden(binding,'post');
  assert.deepEqual(warn.mock.calls[0].arguments,[{event:'tool_count_unavailable'}]);
});
