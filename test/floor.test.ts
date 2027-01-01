/** Verifies which place on the factory floor an issue gets, and which department it stands in. */
import { readFileSync } from 'node:fs';
import { it } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { storageOf } from 'solarsql/node';
import { SCHEMA_SQL } from '../src/records/persistence/schema.ts';
import { floor, floorNow } from '../src/records/rooms/floor.ts';

const load = (name: string) => readFileSync(new URL(`../migrations/${name}.sql`,import.meta.url),'utf8');
const migrations = ['tool-usage','agent-rooms','pd-run','role-mission','opening-term','room-projects','team-retirement','agent-aliases','forums','agent-relief','agent-reports','role-practices','practice-archive','mission-signals','mission-distance','board-pull-requests','agent-faces','board-launches'];
const day = 86_400_000, now = Date.UTC(2027,0,10);
const at = (days: number) => new Date(now-days*day).toISOString();

function store() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(SCHEMA_SQL);
  for (const name of [...migrations,'metrics']) sqlite.exec(load(name));
  const storage = storageOf(sqlite);
  const db = {batch:async (list: {sql: string; params: any[]}[]) => list.map(({sql,params}) => ({rows:storage.sql.exec(sql,...params).toArray()}))};
  for (const [id,name] of [[1,'Owner Screens'],[2,'Types']]) sqlite.prepare('INSERT INTO departments(id,project,name,opened) VALUES(?,?,?,0)').run(id!,'key',name!);
  let next = 0;
  const issue = (body: string, {status = 'open',labels = [] as string[],updated = 1,closed = null as number | null,project = 'shop'} = {}) => {
    const id = `pd-${++next}`;
    sqlite.prepare(`INSERT INTO issues(id,sort_key,tool,project,body,status,type,priority,labels_json,created_at,created_by,updated_at,updated_by,closed_at,closed_by)
      VALUES(?,?,'pd',?,?,?,'task',2,?,?,'a',?,'a',?,?)`).run(id,String(next).padStart(6,'0'),project,body,status,JSON.stringify(labels),at(40),at(updated),closed === null ? null : at(closed),closed === null ? null : 'a');
    return id;
  };
  return {sqlite,issue,db,read:async(options = {}) => (await floor(db as never,'key','shop',{now,...options}))!};
}

it('puts an issue where its state says, and a stopped one on the bench with the day it stopped',async()=>{
  const {issue,read} = store();
  issue('# Not begun'); issue('Left alone',{status:'in_progress',updated:3}); issue('Put off',{status:'deferred',updated:15});
  issue('Closed',{status:'closed',closed:2}); issue('Long closed',{status:'closed',closed:9}); issue('Elsewhere',{project:'other'});
  const boxes = await read();
  assert.deepEqual(boxes.map(box=>[box.text,box.stage,box.stopped === null ? null : (now-box.stopped)/day]),
    [['# Not begun','waiting',null],['Left alone','bench',3],['Put off','bench',15],['Closed','done',null]]);
});

it('holds a closed issue back until its repository has a newer release, however long ago it closed',async()=>{
  const {issue,read} = store(), labels = ['repo:a/app'];
  issue('Before the release',{status:'closed',closed:21,labels}); issue('After it',{status:'closed',closed:19,labels});
  issue('No release known',{status:'closed',closed:1,labels:['repo:a/notes']});
  const at20 = new Map([['a/app',now-20*day]]);
  assert.deepEqual((await read({released:at20})).map(box=>[box.text,box.stage]),[['After it','release'],['No release known','done']]);
  assert.deepEqual((await read({released:new Map([['a/app',now]]),doneFor:30*day})).map(box=>box.stage),['done','done','done']);
});

it('names the department an issue was put in, then the one its label names',async()=>{
  const {sqlite,issue,read} = store();
  const placed = issue('Placed',{labels:['role:types']});
  issue('Labelled',{labels:['role:owner-screens']}); issue('Unknown',{labels:['role:gone']});
  sqlite.prepare("INSERT INTO issue_departments VALUES(?,1,0,'a',0)").run(placed);
  assert.deepEqual((await read()).map(box=>box.department),['Owner Screens','Owner Screens',null]);
  sqlite.exec('UPDATE departments SET closed=1 WHERE id=1');
  assert.deepEqual((await read()).map(box=>box.department),['Types',null,null],'a closed department holds nothing');
});

it('gives a held issue to the department its holder works in, until the lease ends',async()=>{
  const {sqlite,issue,read} = store();
  const id = issue('Held',{labels:['role:types']});
  sqlite.exec('PRAGMA foreign_keys=OFF; PRAGMA ignore_check_constraints=ON');
  const fill = (table: string, known: Record<string,unknown>) => {
    const columns = (sqlite.prepare(`PRAGMA table_info(${table})`).all() as {name: string; notnull: number; dflt_value: unknown; type: string}[])
      .filter(column => column.name in known || (column.notnull && column.dflt_value === null));
    sqlite.prepare(`INSERT INTO ${table}(${columns.map(column=>column.name)}) VALUES(${columns.map(()=>'?')})`)
      .run(...columns.map(column => (column.name in known ? known[column.name] : column.type === 'INTEGER' ? 1 : 'x') as string));
  };
  const incarnation = sqlite.prepare('SELECT incarnation FROM memory_store_identity').get()!.incarnation;
  fill('agent_tags',{id:7,project:'key',name:'painter'});
  fill('agent_sessions',{project:'key',name:'painter',actor:'a',session_id:'s'});
  fill('board_members',{project:'key',agent:7,role:'Owner Screens'});
  fill('issue_claims',{issue_id:id,incarnation,actor:'a',session_id:'s',expires_at:now/1000+60,released_at:null});
  const seen = async (ahead: number) => (await read({now:now+ahead})).map(box=>[box.stage,box.holder,box.department]);
  assert.deepEqual(await seen(0),[['bench','painter','Owner Screens']]);
  assert.deepEqual(await seen(61_000),[['waiting',null,'Types']]);
});

it('answers nothing in a store without the department tables',async()=>{
  const {sqlite,read} = store();
  sqlite.exec('DROP TABLE issue_departments');
  assert.equal(await read(),null);
});

it('reads the releases the scheduled scan kept, and says when it knows none',async()=>{
  const {sqlite,issue,db} = store();
  issue('Closed after the release',{status:'closed',closed:(now-Date.now())/day+1,labels:['repo:A/App']});
  const unknown = (await floorNow(db as never,'key','shop'))!;
  assert.deepEqual([unknown.releases,unknown.boxes[0]!.stage],[false,'done'],'the table is optional');
  for (const name of ['merged-pulls','release-times']) sqlite.exec(load(name));
  sqlite.prepare('INSERT INTO release_times VALUES(?,?,?)').run('key',Date.now(),JSON.stringify({'a/app':Date.now()-2*day}));
  const known = (await floorNow(db as never,'key','shop'))!;
  assert.deepEqual([known.releases,known.boxes[0]!.stage],[true,'release']);
});

it('reads no old closed issue that its own repository has released since, nor more of a closed one than its title',async()=>{
  const {issue,db} = store(), long = 'x'.repeat(900);
  issue('Waits '+long,{status:'closed',closed:15,labels:['repo:A/Slow']}); issue('Released',{status:'closed',closed:15,labels:['repo:a/quick']});
  issue('No repository',{status:'closed',closed:15}); issue('Open '+long);
  let rows: any[] = [];
  const counted = {batch:async (list: {sql: string; params: any[]}[]) => { const answer = await db.batch(list); rows = answer[1]!.rows; return answer; }};
  const boxes = await floor(counted as never,'key','shop',{now,released:new Map([['a/slow',now-20*day],['a/quick',now-10*day]])});
  assert.deepEqual(rows.map(row=>[String(row.body).slice(0,5),String(row.body).length]),[['Waits',200],['Open ',400]]);
  assert.deepEqual(boxes!.map(box=>box.stage),['release','waiting']);
});
