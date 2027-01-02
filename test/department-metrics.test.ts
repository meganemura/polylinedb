/** Verifies metrics, targets, values and the department of an issue, and that a change of departments alters no value. */
import { readFileSync } from 'node:fs';
import { it, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { storageOf } from 'solarsql/node';
import { createAccessVerifier } from '../src/service/access.ts';
import { handleRequest } from '../src/service/index.ts';
import { floor } from '../src/records/rooms/floor.ts';
import { d1Executor } from '../src/service/d1.ts';
import { SCHEMA_SQL } from '../src/records/persistence/schema.ts';

const pair = await crypto.subtle.generateKey(
  { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
  true,
  ['sign', 'verify'],
);
const publicKey = await crypto.subtle.exportKey('jwk', pair.publicKey);
const issuer = 'https://polylinedb-test.cloudflareaccess.com';
const authenticate = createAccessVerifier(async () =>
  Response.json({ keys: [{ ...publicKey, kid: 'test', alg: 'RS256', use: 'sig' }] }),
);

async function makeJwt(sub: string): Promise<string> {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const encoded = `${encode({ alg: 'RS256', kid: 'test' })}.${encode({
    iss: issuer,
    aud: ['polylinedb-test'],
    sub,
    exp: Math.floor(Date.now() / 1000) + 300,
  })}`;
  const signature = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', pair.privateKey, new TextEncoder().encode(encoded));
  return `${encoded}.${Buffer.from(signature).toString('base64url')}`;
}

function makeWorkerEnv(actors = '["access:alice","access:bob"]') {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(SCHEMA_SQL);
  sqlite.exec(readFileSync(new URL("../migrations/tool-usage.sql",import.meta.url),"utf8"));
  const storage = storageOf(sqlite);
  const prepare = (sql: string) => {
    const make = (params: (string | number | null)[]) => ({
      sql,
      params,
      bind: (...values: (string | number | null)[]) => make(values),
      all: async () => ({ success: true, results: storage.sql.exec(sql, ...params).toArray() }),
    });
    return make([]);
  };
  const DB = {
    prepare,
    async batch(statements: ReturnType<typeof prepare>[]) {
      sqlite.exec('BEGIN IMMEDIATE');
      try {
        const results = statements.map(({ sql, params }) => ({ success: true, results: storage.sql.exec(sql, ...params).toArray() }));
        sqlite.exec('COMMIT');
        return results;
      } catch (error) {
        sqlite.exec('ROLLBACK');
        throw error;
      }
    },
  };
  const env = {
    DB,
    ACCESS_TEAM_DOMAIN: 'polylinedb-test.cloudflareaccess.com',
    ACCESS_AUD: 'polylinedb-test',
    ACCESS_ACTORS: actors,
    ALLOWED_ORIGINS: '["https://client.example"]',
  };
  return { sqlite, env };
}

const migrations = ['agent-rooms','pd-run','role-mission','opening-term','room-projects','team-retirement','agent-aliases','forums','agent-relief','agent-reports','role-practices','practice-archive','mission-signals','mission-distance','board-pull-requests','agent-faces','board-launches'];
const project = 'test/metrics', day = 86_400_000;
const site = 'https://pd.example', board = site+'/ui/board?project='+encodeURIComponent(project);
const load = (name: string) => readFileSync(new URL(`../migrations/${name}.sql`,import.meta.url),'utf8');

// HQ leads Types, Trust and Tools. The tables come after the departments, as they do on a store in use.
async function fixture(t: TestContext,{tables = true} = {}) {
  const {sqlite,env} = makeWorkerEnv('["access:alice"]');
  t.after(()=>sqlite.close());
  sqlite.exec('PRAGMA foreign_keys=ON');
  for (const name of migrations) sqlite.exec(load(name));
  const jwt = await makeJwt('alice');
  const caller = () => {
    const session_id = randomUUID();
    return async (name: string, args: Record<string,unknown> = {}, refused = false): Promise<any> => {
      const response = await handleRequest(new Request(site+'/mcp',{
        method:'POST',headers:{'content-type':'application/json',accept:'application/json, text/event-stream','mcp-protocol-version':'2025-11-25','cf-access-jwt-assertion':jwt},
        body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:{project,session_id,...args}}}),
      }),env,authenticate);
      const json = await response.json() as any;
      assert.equal(json.result?.isError,refused,JSON.stringify(json));
      return refused ? JSON.stringify(json.result) : json.result.structuredContent;
    };
  };
  const post = (body: Record<string,string>) => handleRequest(new Request(board,{method:'POST',headers:{origin:site,'cf-access-jwt-assertion':jwt},body:new URLSearchParams(body)}),env,authenticate);
  const visit = (path: string) => handleRequest(new Request(site+path,{headers:{'cf-access-jwt-assertion':jwt}}),env,authenticate);
  const get = async (path: string) => {
    const response = await visit(path);
    const html = await response.text();
    assert.equal(response.status,200,html);
    return html.slice(html.indexOf('<main'));
  };
  const chief = caller();
  await chief('agent_register',{agent:'chief',kind:'claude',room:'general'});
  const define = async (role: string, parent?: string) => {
    const {id} = await chief('team_role_define',{role,purpose:role,mission:'Lead '+role,...(parent ? {parent} : {})});
    assert.equal((await post({job:String(id),decision:'approve'})).status,303);
  };
  await define('HQ'); await chief('team_role_join',{role:'HQ'});
  for (const role of ['Types','Trust','Tools']) await define(role,'HQ');
  const typist = caller();
  await typist('agent_register',{agent:'typist',kind:'codex',room:'general'});
  await typist('team_role_join',{role:'Types'});
  if (tables) sqlite.exec(load('metrics'));
  const count = (table: string) => Number(sqlite.prepare(`SELECT count(*) AS n FROM ${table}`).get()!.n);
  const issue = async (body: string, priority = 2, labels: string[] = []) => {
    const response = await handleRequest(new Request(site+'/v1/operations',{method:'POST',headers:{'content-type':'application/json','cf-access-jwt-assertion':jwt},
      body:JSON.stringify({op:'create',prefix:'pd',request_id:randomUUID(),tool:'tests',project,body,priority,labels})}),env,authenticate);
    return (await response.json() as any).issue.id as string;
  };
  return {caller,sqlite,env,chief,typist,post,get,visit,define,count,issue};
}
const typed = {metric:'Typed share',confirms:'How much of the code has a type',method:'Value coverage of all places',unit:'%',direction:'up'};
const wrong = {metric:'Wrong types',confirms:'No type is false',method:'Count of false types',unit:'件',direction:'down'};
const now = Date.now();
const value = (subject: string, number: number | undefined, ago: number, more = {}) => ({action:'record',metric:'Typed share',subject,...(number === undefined ? {} : {value:number}),measured_at:now-ago*day,evidence:'run 12',revision:'abc',tools:'tool 1.0',...more});
const standing = async (call: any, subject: string, metric = 'Typed share') =>
  (await call('department',{action:'metrics'})).metrics.find((m: any)=>m.name===metric).subjects.find((s: any)=>s.subject===subject);

it('numbers the present departments and refuses calls before the tables are there',async t=>{
  const {sqlite,chief,get} = await fixture(t,{tables:false});
  assert.deepEqual(await chief('department',{action:'metrics'}),{metrics:null});
  assert.match(await chief('department',value('app',1,0),true),/metrics_unavailable/);
  assert.doesNotMatch(await get('/ui/board?project='+encodeURIComponent(project)+'&dept=Types'),/department-issues|class="standings"/);
  await get('/ui/today?project='+encodeURIComponent(project));
  const issues = '/ui/projects/'+encodeURIComponent(project);
  assert.doesNotMatch(await get(issues),/name="department"/,'no filter that could only answer nothing');
  sqlite.exec(load('metrics'));
  assert.match(await get(issues+'?view=list'),/name="department"/);
  assert.match(await get(issues),/class="floor"/);
  assert.deepEqual(sqlite.prepare('SELECT d.name,p.name AS parent,d.closed FROM departments d LEFT JOIN departments p ON p.id=d.parent ORDER BY d.id').all().map(row=>({...row})),
    [['HQ',null],['Types','HQ'],['Trust','HQ'],['Tools','HQ']].map(([name,parent])=>({name,parent,closed:null})));
});

it('keeps measured values apart from targets, and a missing one apart from 0',async t=>{
  const {chief,typist,sqlite,count} = await fixture(t);
  await typist('department',{action:'record',metric:'Typed share',value:1,measured_at:now,evidence:'x'},true);
  assert.equal((await typist('department',{action:'define',...typed})).version,1);
  assert.equal((await typist('department',{action:'define',...typed})).version,1,'the same definition adds nothing');
  await typist('department',{action:'define',...wrong});
  assert.match(await typist('department',{action:'define',metric:'Typed share',unit:'件'},true),/keeps its unit/);
  assert.match(await typist('department',{action:'follow',metric:'Typed share',role:'Trust',kind:'result',reason:'Mine'},true),/leader_required/);
  await chief('department',{action:'follow',metric:'Typed share',role:'Types',kind:'result',pair:'Wrong types',reason:'Mission'});
  assert.equal((await standing(chief,'')).state,'unmeasured');

  const first = await typist('department',value('app',0,3));
  assert.deepEqual([first.recorded,(await typist('department',value('app',0,3))).recorded,count('metric_values')],[true,false,1],'a repeated call stores one value');
  assert.match(await typist('department',value('app',5,3),true),/metric_conflict/);
  assert.deepEqual([(await standing(chief,'app')).value,(await standing(chief,'app')).state],[0,'no_target'],'0 is a value, and no target is no failure');
  await typist('department',value('app',undefined,2),true);
  await typist('department',value('app',undefined,2,{reason:'The app did not start'}));
  assert.deepEqual([(await standing(chief,'app')).state,(await standing(chief,'app')).reason],['failed','The app did not start']);
  await typist('department',value('app',90,1,{numerator:9,denominator:10}));

  const goal = {action:'target',metric:'Typed share',owner_words:'90%でいい',approved_at:now-1000};
  assert.match(await typist('department',{action:'target',metric:'Typed share',value:90},true),/owner_words/);
  assert.equal((await typist('department',{...goal,value:80})).recorded,true);
  assert.equal((await typist('department',{...goal,value:80})).recorded,false);
  assert.equal((await standing(chief,'app')).state,'undecided','a metric is not met while its pair is unmeasured');
  await typist('department',{action:'record',metric:'Wrong types',subject:'app',value:0,measured_at:now-day,evidence:'run 13'});
  assert.equal((await standing(chief,'app')).state,'met');
  await typist('department',{...goal,value:100,subject:'app'});
  assert.deepEqual([(await standing(chief,'app')).state,(await standing(chief,'app')).distance],['missed',10],'a target of one app stands before the common one');
  await typist('department',{...goal,subject:'app',value:50,owner_words:'50%',approved_at:now-2*day});
  assert.equal((await standing(chief,'app')).target.value,100,'an older approval stored late stays below a newer one');
  await typist('department',{...goal,subject:'app',value:95,approved_at:now-500,starts_at:now-3*day});
  assert.equal((await standing(chief,'app')).target.value,95,'a newer approval stands though its start lies further back');
  await typist('department',{...goal,subject:'app',approved_at:now-100});
  assert.equal((await standing(chief,'app')).state,'no_target','a withdrawn target leaves none');
  assert.equal(count('metric_targets'),5,'earlier targets stay');

  await typist('department',{action:'retract',id:first.id,reason:'Wrong app'});
  await typist('department',{action:'retract',id:first.id,reason:'Again'},true);
  assert.throws(()=>sqlite.exec('UPDATE metric_values SET value=3 WHERE id='+first.id),/measurement_kept/);
  assert.equal((await typist('department',value('app',1,3))).recorded,true,'the right value takes the place of a retracted one');
  const past = await chief('department',{action:'history',metric:'Typed share',subject:'app'});
  assert.deepEqual(past.values.map((v: any)=>[v.value,v.retraction]),[[0,'Wrong app'],[1,null],[null,null],[90,null]]);
  assert.deepEqual((await chief('department',{action:'history',metric:'Typed share',after:past.values[1].id,until:now-2*day})).values.length,1);
  assert.match(await chief('department',{action:'history',metric:'Typed share',value:1},true),/and not value/);
});

it('starts a new version when the method changes and marks an old value',async t=>{
  const {typist,chief} = await fixture(t);
  await typist('department',{action:'define',...typed});
  await typist('department',value('app',70,9));
  assert.equal((await standing(chief,'app')).stale,true);
  await typist('department',{action:'define',metric:'Typed share',stale_days:30});
  assert.equal((await standing(chief,'app')).stale,false);
  assert.equal((await typist('department',{action:'define',metric:'Typed share',method:'Without tests'})).version,2);
  assert.equal((await standing(chief,'app')).state,'unmeasured','a value of the former method is no current value');
});

it('leaves values, targets and trends as they were through five changes of departments',async t=>{
  const {sqlite,chief,typist,post,get,define,count} = await fixture(t);
  await typist('department',{action:'define',...typed});
  await chief('department',{action:'follow',metric:'Typed share',role:'Types',kind:'result',reason:'Mission'});
  sqlite.exec(load('metric-tree'));
  await chief('department',{action:'arrange',metric:typed.metric,path:['Safe','Types'],hypotheses:[]});
  for (const [number,ago] of [[60,3],[65,2],[70,1]]) await typist('department',value('app',number,ago,
    {numerator:number,denominator:100,causes:[{name:'Missing',count:100-number}]}));
  await typist('department',{action:'target',metric:'Typed share',value:90,owner_words:'90',approved_at:now-1000});
  const metric = async () => (await chief('department',{action:'metrics'})).metrics[0];
  const line = async () => /<svg class="trend"[\s\S]*?<\/svg>/.exec(await get('/ui/today?project='+encodeURIComponent(project)))![0];
  const values = JSON.stringify(sqlite.prepare('SELECT * FROM metric_values').all()), before = (await metric()).subjects, drawn = await line();
  assert.match(drawn,/<polyline/);
  const same = async (scene: string) => {
    assert.deepEqual((await metric()).path,['Safe','Types'],scene);
    assert.equal(JSON.stringify(sqlite.prepare('SELECT * FROM metric_values').all()),values,scene);
    assert.deepEqual([(await metric()).subjects,await line(),count('metric_targets')],[before,drawn,1],scene);
  };
  const number = (name: string) => sqlite.prepare('SELECT id,parent,closed,successor FROM departments WHERE project=? AND name=? ORDER BY id DESC').get(project,name)!;
  const types = number('Types').id;

  // Renamed: pd has no command for it yet, and the number already holds.
  sqlite.exec('PRAGMA foreign_keys=OFF');
  for (const name of ['Typing','Types']) {
    const old = name === 'Typing' ? 'Types' : 'Typing';
    sqlite.exec(`UPDATE board_roles SET role='${name}' WHERE role='${old}'; UPDATE board_members SET role='${name}' WHERE role='${old}'`);
    assert.equal(number(name).id,types); await same('renamed');
  }
  sqlite.exec('PRAGMA foreign_keys=ON');
  // Moved below another department.
  sqlite.exec("UPDATE board_roles SET parent='Trust' WHERE role='Types'");
  assert.deepEqual([number('Types').id,number('Types').parent],[types,number('Trust').id]); await same('moved');
  sqlite.exec("UPDATE board_roles SET parent='HQ' WHERE role='Types'");
  // Split: a new number, and the metric stays where it was until a leader moves it.
  await define('Types Apps','Types');
  assert.notEqual(number('Types Apps').id,types);
  assert.deepEqual((await metric()).departments.map((d: any)=>d.role),['Types']); await same('split');
  // Merged: the metric has nobody, and the destination is only offered.
  await chief('team_reorganize',{action:'merge',source:'Types',destination:'Tools',reason:'One team'});
  assert.deepEqual([number('Types').closed === null,number('Types').successor],[false,number('Tools').id]);
  assert.deepEqual([(await metric()).departments,(await metric()).former],[[],{role:'Types',successor:'Tools'}]); await same('merged');
  assert.match(await get('/ui/today?project='+encodeURIComponent(project)),/担当なし<\/em>（前は Types、候補は Tools）/);
  await chief('department',{action:'follow',metric:'Typed share',role:'Trust',kind:'result',reason:'Took over'}); await same('taken over');
  // Closed.
  sqlite.exec("UPDATE staffing_jobs SET state='retired' WHERE state='open'");
  await chief('team_close_role',{role:'Trust',reason:'Done'});
  assert.deepEqual([(await metric()).departments,(await metric()).former],[[],{role:'Trust',successor:null}]); await same('closed');
  // A department that opens again under an old name is another one.
  await define('Trust','HQ');
  assert.equal(count("departments WHERE name='Trust'"),2);
  assert.equal((await post({target:'Typed share',subject:'',value:'abc'})).status,400);
});

it('breaks the line between conditions and lets the owner change a target on the screen',async t=>{
  const {typist,chief,post,get} = await fixture(t);
  await typist('department',{action:'define',...typed,confirms:'<b>x</b>'});
  await chief('department',{action:'follow',metric:'Typed share',role:'Types',kind:'result',reason:'Mission'});
  for (const [number,ago,revision] of [[60,4,'a'],[65,3,'a'],[70,2,'b'],[75,1,'b']] as const) await typist('department',value('app',number,ago,{revision}));
  const today = '/ui/today?project='+encodeURIComponent(project), types = '/ui/board?project='+encodeURIComponent(project)+'&dept=Types';
  assert.equal((await get(today)).match(/<polyline/g)!.length,2);
  assert.equal((await post({target:'Typed share',subject:'app',value:'80.5',due:'2099-01-31'})).headers.get('location'),today);
  const saved = await get(today);
  assert.match(saved,/目標 80\.5%以上（01\/31 まで）/);
  assert.match(saved,/目標まで 5\.5pt/);
  assert.match(saved,/&lt;b&gt;x/);
  assert.match((await post({target:'Typed share',subject:'app',value:'',role:'Types'})).headers.get('location')!,/&dept=Types$/);
  assert.match(await get(types),/目標未設定[\s\S]*目標なし/);
});

it('routes a ready label through successive department names without editing the issue',async t=>{
  const {sqlite,env,chief,typist,issue}=await fixture(t);
  const id=await issue('Former name');
  const labels='["ready","role:types"]';
  sqlite.prepare('UPDATE issues SET labels_json=? WHERE id=?').run(labels,id);
  const department=async()=> (await floor(d1Executor(env.DB),project,project))?.find(box=>box.id===id)?.department;
  assert.equal(await department(),'Types');
  sqlite.exec(load('department-renames'));
  await chief('team_role_update',{role:'Types',new_name:'First Name'});
  await chief('team_role_update',{role:'First Name',new_name:'Build_Team'});
  sqlite.prepare('UPDATE issues SET labels_json=? WHERE id=?').run('["ready","role:build_team"]',id);
  assert.equal((await typist('check',{finished:true})).issue,id);
  await chief('team_role_update',{role:'Build_Team',new_name:'Syntax'});
  assert.equal(await department(),'Syntax');
  assert.equal((await typist('check',{finished:true})).issue,id);
  sqlite.prepare('UPDATE issues SET labels_json=? WHERE id=?').run(labels,id);
  assert.equal(await department(),'Syntax');
  assert.equal((await chief('check',{finished:true})).issue,undefined);
  assert.equal((await typist('check',{finished:true})).issue,id);
  assert.equal(sqlite.prepare('SELECT labels_json FROM issues WHERE id=?').get(id)?.labels_json,labels);
  sqlite.prepare('UPDATE issues SET labels_json=? WHERE id=?').run('["ready","role:first-name"]',id);
  assert.equal(await department(),'Syntax');
  await chief('team_role_update',{role:'Tools',new_name:'First-Name'});
  assert.equal(await department(),'First-Name');
  assert.equal((await typist('check',{finished:true})).issue,undefined);
  await chief('team_role_update',{role:'First-Name',new_name:'Build'});
  assert.equal(await department(),null);
  assert.equal((await typist('check',{finished:true})).issue,undefined);
});

it('department renames preserve membership, ancestry and former names', async t=>{
  const {sqlite,chief,typist,caller,visit,count,issue} = await fixture(t);
  const page = (role: string) => '/ui/board?project='+encodeURIComponent(project)+'&dept='+role;
  assert.equal((await visit(page('Nobody'))).status,404,'a store without the table of renames');
  sqlite.exec(load('department-renames'));
  const rename = 'team_role_update', edit = {role:'Types',new_name:'Languages'};
  const approval = {owner_words:'Rename HQ to Mission Control',approved_at:Date.now()};
  const root = {role:'HQ',new_name:'Mission Control'};
  const before = sqlite.prepare('SELECT id,parent FROM departments WHERE name=?').get('Types');
  const counts = () => ['board_roles','board_members','staffing_jobs','departments'].map(count);
  const ticket = await issue('Keep the department');
  await typist('department',{action:'assign',role:'Types',issues:[ticket]});
  await typist('department',{action:'define',...typed});
  await typist('department',{action:'define',...wrong});
  await chief('department',{action:'follow',metric:'Typed share',role:'Types',kind:'result',pair:'Wrong types',reason:'Mission'});
  await typist('team_role_update',{role:'Types',scope:'role',slot:1,practice:'Check',source:'Lead',decided_on:'2026-12-31'});
  sqlite.prepare("INSERT INTO memories VALUES ('team-m1','1',?,'Role handoff: Types','Types',1,'today','a','today','a')").run(project);
  sqlite.prepare("INSERT INTO room_messages(project,room,topic,kind,send_key,writer,body,sent_at,urgency) SELECT project,room,'mission-review:Types','notice','historic',agent,'Types',1,'break' FROM room_members LIMIT 1").run();
  const original = counts();
  await typist(rename,edit,true);
  await chief(rename,{...edit,new_name:'Tools'},true);
  await chief(rename,{...edit,mission:'Other'},true);
  await chief(rename,root,true);
  await typist(rename,{...root,...approval},true);
  assert.equal(count('department_renames'),0);
  await chief(rename,{...root,...approval});
  await chief(rename,edit);
  await chief(rename,{role:'Languages',new_name:'Syntax'});
  await chief(rename,{role:'Tools',new_name:'Types'},true);
  assert.deepEqual(counts(),original);
  assert.deepEqual(sqlite.prepare('SELECT id,parent FROM departments WHERE name=?').get('Syntax'),before);
  assert.deepEqual(sqlite.prepare('PRAGMA foreign_key_check').all(),[]);
  assert.equal(count('department_renames'),3);
  assert.equal(sqlite.prepare('SELECT owner_words FROM department_renames WHERE old_name=?').get('HQ')!.owner_words,approval.owner_words);
  assert.equal(count("role_practices WHERE role='Syntax'"),1);
  assert.equal(count("memories WHERE title='Role handoff: Syntax' AND version=3 AND body='Types'"),1);
  assert.equal(count("room_messages WHERE topic='mission-review:Syntax' AND body='Types'"),1);
  assert.ok(JSON.stringify(await typist('department',{action:'issues',role:'Syntax'})).includes(ticket));
  assert.ok(JSON.stringify(await typist('department',{action:'metrics',role:'Syntax'})).includes('Typed share'));
  for (const former of ['Types','Languages']) {
    const moved = await visit(page(former));
    assert.equal(moved.status,302);
    assert.equal(moved.headers.get('location'),page('Syntax'));
  }
  assert.equal((await visit(page('Syntax'))).status,200);
  assert.equal((await visit(page('Nobody'))).status,404);
  const guest = caller();
  assert.equal((await guest('pd_run',{role:'Types'})).choices[0].role,'Syntax');
  await guest('agent_register',{agent:'guest',kind:'codex',room:'general'});
  await guest('team_role_join',{role:'Types'});
  assert.equal(count("board_members WHERE role='Syntax'"),2);
  assert.equal(count("board_roles WHERE parent='Mission Control'"),3);
  const back={role:'Syntax',new_name:'Types'};
  await chief(rename,back,true);
  sqlite.exec(load('department-returns'));
  await chief(rename,{...back,new_name:'types'},true);
  await chief(rename,{role:'Tools',new_name:'Types'},true);
  await typist(rename,back,true);
  await chief(rename,back);
  assert.equal(count("board_members WHERE role='Types'"),2);
  assert.equal(count("memories WHERE title='Role handoff: Types' AND version=4"),1);
  await chief(rename,{role:'Types',new_name:'Syntax'});
  await chief(rename,back);
  await chief(rename,{role:'Tools',new_name:'Syntax'},true);
  assert.equal(count("department_rename_history WHERE old_name='Types'"),2);
  assert.equal(count("department_rename_history WHERE old_name='Syntax'"),2);
  assert.equal(count("department_renames WHERE old_name='Types'"),0);
  assert.deepEqual(sqlite.prepare('SELECT id,parent FROM departments WHERE name=?').get('Types'),before);
  const restore={role:'Mission Control',new_name:'HQ'};
  await chief(rename,restore,true);
  await chief(rename,{...restore,owner_words:'Restore HQ',approved_at:Date.now()});
  assert.equal(count("board_roles WHERE parent='HQ'"),3);
  assert.equal(count("department_rename_history WHERE owner_words IS NOT NULL"),2);
  assert.equal(count("department_rename_history"),7);
  assert.deepEqual(sqlite.prepare('PRAGMA foreign_key_check').all(),[]);
});

it('orders the issues of a department inside one priority and keeps every change',async t=>{
  const {sqlite,typist,chief,post,get,count,issue} = await fixture(t);
  const a = await issue('First'), b = await issue('Second'), c = await issue('Third'), urgent = await issue('Urgent',1), other = await issue('Elsewhere');
  const order = async () => (await typist('department',{action:'issues',role:'Types'})).issues.map((i: any)=>i.id);
  assert.match(await typist('department',{action:'assign',role:'Types',issues:['pd-999']},true),/not_found/);
  assert.equal((await typist('department',{action:'assign',role:'Types',issues:[a,b,c,urgent]})).changed,4);
  assert.equal((await typist('department',{action:'assign',role:'Types',issues:[a]})).changed,0);
  assert.deepEqual(await order(),[urgent,a,b,c]);
  assert.match(await typist('department',{action:'order',role:'Trust',issues:[a]},true),/leader_required/);
  await typist('department',{action:'order',role:'Types',issues:[other]},true);
  await typist('department',{action:'order',role:'Types',issues:[c,b]});
  assert.deepEqual(await order(),[urgent,c,b,a]);

  const types = '/ui/board?project='+encodeURIComponent(project)+'&dept=Types';
  const page = async () => [...(await get(types)).split('id="issues"')[1]!.matchAll(/href="\/ui\/i\/(pd-\d+)"/g)].map(match=>match[1]);
  assert.deepEqual(await page(),[urgent,c,b,a]);
  assert.match((await post({raise:a,above:b,role:'Types'})).headers.get('location')!,/&dept=Types#issues$/);
  await post({raise:a,above:b,role:'Types'});
  assert.deepEqual(await page(),[urgent,c,a,b],'a repeated press does not turn the order back');
  await post({raise:c,above:urgent,role:'Types'});
  assert.deepEqual(await order(),[urgent,c,a,b],'the place never passes a priority');
  const filtered = /href="([^"]+\?view=list&amp;department=Types)"/.exec(await get(types))![1]!.replace('&amp;','&');
  const found = (path: string) => get(path).then(html=>[...new Set([...html.split('Recently closed')[0]!.matchAll(/href="\/ui\/i\/(pd-\d+)/g)].map(match=>match[1]))]);
  assert.deepEqual(await found(filtered),[urgent,c,a,b]);
  assert.deepEqual(await found(filtered.replace('=Types','=Nowhere')),[]);
  assert.match(await get(filtered),/<option value="Types" selected>/);

  assert.equal((await post({unassign:c,role:'Types'})).status,303);
  assert.equal((await post({assign:'nonsense',role:'Types'})).status,400);
  await post({assign:other,role:'Trust'});
  assert.deepEqual(await order(),[urgent,a,b]);
  assert.deepEqual(sqlite.prepare('SELECT count(*) AS n FROM issue_department_changes WHERE issue=?').get(c)!.n,3,'assigned, ordered, taken out');
  await chief('team_reorganize',{action:'merge',source:'Types',destination:'Tools',reason:'One team'});
  assert.match(await typist('department',{action:'issues',role:'Types'},true),/department_not_found/);
  assert.equal(count('issue_departments WHERE department IS NOT NULL'),4,'the merge moves no issue by itself');
  const offer = await chief('department',{action:'issues',role:'Tools'});
  assert.deepEqual([offer.issues,offer.offered.map((i: any)=>[i.id,i.former])],[[],[[urgent,'Types'],[a,'Types'],[b,'Types']]]);
  assert.match(await get(types.replace('Types','Tools')),/この部署に入れる候補[\s\S]*前の部署 · Types/);
  // Merged once more, then closed for good: the issues stay in sight of the last heir, and then of the top department.
  const offeredTo = async (role: string) => (await chief('department',{action:'issues',role})).offered.map((i: any)=>[i.id,i.former]);
  await chief('team_reorganize',{action:'merge',source:'Tools',destination:'Trust',reason:'One team'});
  assert.deepEqual(await offeredTo('Trust'),[[urgent,'Types'],[a,'Types'],[b,'Types']]);
  assert.deepEqual(await offeredTo('HQ'),[]);
  sqlite.prepare('UPDATE departments SET closed=?,successor=NULL WHERE name=?').run(now,'Trust');
  assert.deepEqual((await offeredTo('HQ')).map(([id]: [string])=>id).sort(),[urgent,a,b,other].sort());
});

it('keeps measured causes separate from tree headings and hypotheses across retries and withdrawal',async t=>{
  const {chief,typist,sqlite,count}=await fixture(t);
  await chief('department',{action:'define',...typed});
  await chief('department',{action:'define',...wrong});
  const causes=[{name:'Library',count:2,freed:1},{name:'Argument',count:1}];
  const sample=value('Shop',70,1,{numerator:7,denominator:10,causes});
  const branch={action:'arrange',metric:typed.metric,path:['Safe changes','Types'],hypotheses:[wrong.metric]};
  assert.match(await chief('department',branch,true),/metric-tree.sql/);
  assert.match(await typist('department',sample,true),/metric-tree.sql/);
  assert.equal(count('metric_values'),0);
  await typist('department',value('Shop',60,2));
  sqlite.exec(load('metric-tree'));
  assert.equal((await standing(chief,'Shop')).causes,undefined);
  assert.match(await chief('department',{...branch,hypotheses:['Other project']},true),/in this project/);
  assert.match(await chief('department',{...branch,hypotheses:[typed.metric]},true),/self references/);
  await chief('department',branch);
  for (const invalid of [[],[{name:'One',count:2}],[{name:'One',count:3,freed:4}],
    [{name:'One',count:1},{name:'One',count:2}],[{name:'One',count:-1}],[{name:'One',count:3,extra:1}]])
    await typist('department',{...sample,causes:invalid},true);
  await typist('department',{...sample,value:69},true);
  await typist('department',{...sample,value:undefined,reason:'missing'},true);
  assert.equal(count('metric_values'),1);
  const saved=await typist('department',sample);
  assert.equal((await typist('department',sample)).recorded,false);
  assert.match(await typist('department',{...sample,causes:[{name:'Other',count:3}]},true),/metric_conflict/);
  const read=async()=> (await chief('department',{action:'metrics'})).metrics.find((m:any)=>m.name===typed.metric);
  const metric=await read();
  assert.deepEqual(metric.path,branch.path);
  assert.deepEqual(metric.hypotheses,branch.hypotheses);
  assert.deepEqual(metric.subjects[0].causes,causes);
  await typist('department',{action:'retract',id:saved.id,reason:'Wrong sample'});
  assert.equal((await read()).subjects[0].causes,undefined);
  const history=await chief('department',{action:'history',metric:typed.metric});
  assert.deepEqual(history.values[1].causes,causes);
  await typist('department',value('Shop',100,1,{numerator:10,denominator:10,causes:[]}));
  assert.deepEqual((await read()).subjects[0].causes,[]);
  await typist('department',value('Shop',3,1,{metric:wrong.metric,causes}));
  assert.deepEqual((await standing(chief,'Shop',wrong.metric)).causes,causes);
  const half={numerator:1,denominator:2,causes:[{name:'Library',count:1}]};
  for (const rate of [49.9,50.1]) await typist('department',value('Boundary '+rate,rate,1,half));
  for (const rate of [49.8999,50.1001]) await typist('department',value('Outside '+rate,rate,1,half),true);
});

it('adds later evidence once without replacing an existing measurement',async t=>{
  const {sqlite,chief,typist,count}=await fixture(t);
  await chief('department',{action:'define',...typed});
  const sample=value('Shop',40,1,{numerator:4,denominator:10});
  const {id}=await typist('department',sample);
  const before=sqlite.prepare('SELECT * FROM metric_values').get();
  const causes=[{name:'Library',count:5},{name:'Other',count:1}];
  const detail={action:'explain',metric:typed.metric,subject:'Shop',id,causes,evidence:'Classification 2'};
  assert.match(await chief('department',detail,true),/metric-tree.sql/);
  sqlite.exec(load('metric-tree'));
  await chief('department',{...detail,subject:'Elsewhere'},true);
  await chief('department',{...detail,causes:[]},true);
  assert.equal(count('metric_explanations'),0);
  assert.equal((await chief('department',detail)).recorded,true);
  assert.equal((await chief('department',detail)).recorded,false);
  assert.equal((await typist('department',sample)).recorded,false);
  await chief('department',{...detail,evidence:'Changed'},true);
  await chief('department',{...detail,causes:[{name:'Other',count:6}]},true);
  assert.equal(count('metric_explanations'),1);
  const current=await standing(chief,'Shop');
  assert.deepEqual([current.value_id,current.causes,current.cause_evidence,current.evidence],[id,causes,detail.evidence,sample.evidence]);
  const {causes:original,...after}=sqlite.prepare('SELECT * FROM metric_values').get()!;
  assert.equal(original,null);
  assert.deepEqual({...after},{...before});
  await chief('department',{action:'retract',id,reason:'Wrong baseline'});
  await chief('department',detail,true);
  const next=await typist('department',sample);
  assert.notEqual(next.id,id);
  assert.equal((await standing(chief,'Shop')).causes,undefined);
  const {values}=await chief('department',{action:'history',metric:typed.metric});
  assert.deepEqual(values[0].causes,causes);
  assert.equal(values[1].causes,undefined);
});

it('shows later causes on a backfilled current method even when an old method has a newer date',async t=>{
  const {sqlite,chief}=await fixture(t);
  sqlite.exec(load('metric-tree'));
  await chief('department',{action:'define',...typed});
  await chief('department',value('Shop',90,1));
  await chief('department',{action:'define',metric:typed.metric,method:'Including tests'});
  const {id}=await chief('department',value('Shop',80,2,{numerator:8,denominator:10}));
  const causes=[{name:'Argument',count:2}];
  await chief('department',{action:'explain',id,subject:'Shop',metric:typed.metric,causes,evidence:'New audit'});
  const current=await standing(chief,'Shop');
  assert.deepEqual([current.value_id,current.value,current.causes],[id,80,causes]);
});

it('shows the newest earlier breakdown of the same method on Outcomes, and never as the breakdown of the newest value',async t=>{
  const {sqlite,chief,get}=await fixture(t);
  sqlite.exec(load('metric-tree'));
  await chief('department',{action:'define',...typed});
  await chief('department',{action:'arrange',metric:typed.metric,path:['Safe'],hypotheses:[]});
  const today=()=>get('/ui/today?project='+encodeURIComponent(project));
  await chief('department',value('Shop',70,5,{numerator:7,denominator:10,causes:[{name:'Oldest',count:3}]}));
  const {id}=await chief('department',value('Shop',80,3,{numerator:8,denominator:10}));
  await chief('department',{action:'explain',id,subject:'Shop',metric:typed.metric,causes:[{name:'Argument',count:2}],evidence:'Later audit'});
  await chief('department',value('Shop',90,1,{numerator:9,denominator:10}));
  const html=await today();
  assert.match(html,/内訳は前の値のもの（Shop [^（）]* の 80%）/); assert.match(html,/Argument/); assert.doesNotMatch(html,/Oldest/);
  const now=await standing(chief,'Shop');
  assert.deepEqual([now.value,now.causes,now.earlier],[90,undefined,undefined],'an agent is not handed causes of another value');
  await chief('department',{action:'retract',id,reason:'Wrong'});
  assert.match(await today(),/Oldest/);
  await chief('department',{action:'define',metric:typed.metric,method:'Including tests'});
  await chief('department',value('Shop',60,0));
  assert.doesNotMatch(await today(),/Oldest|内訳は前の値/,'another method has other causes');
});

it('routes the next ready issue by department before relying on legacy role labels',async t=>{
  const {typist,chief,issue,sqlite}=await fixture(t);
  const next=async (who=typist)=>(await who('check',{finished:true})).issue;
  const legacy=await issue('Old routing',2,['ready','role:types']);
  assert.equal(await next(),legacy);
  await chief('department',{action:'assign',role:'HQ',issues:[legacy]});
  assert.equal(await next(),undefined);
  assert.equal(await next(chief),legacy);
  await chief('department',{action:'assign',issues:[legacy]});
  assert.equal(await next(),undefined);
  assert.equal(await next(chief),undefined);

  const a=await issue('First',2,['ready']), b=await issue('Second',2,['ready','role:hq']);
  const wait=await issue('Wait',0,['ready','owner-action']), draft=await issue('Draft',0);
  const assign=(issues:string[])=>typist('department',{action:'assign',role:'Types',issues});
  await assign([a,b,wait,draft]);
  assert.equal(await next(),a);
  assert.equal(await next(chief),undefined);
  await typist('department',{action:'order',role:'Types',issues:[b]});
  assert.equal(await next(),b);
  const urgent=await issue('Urgent',1,['ready']);
  await assign([urgent]);
  assert.equal(await next(),urgent);
  const stale=await issue('Stale',2,['ready','role:types']);
  await assign([stale]);
  sqlite.exec("UPDATE departments SET closed=1 WHERE name='Types'");
  assert.equal(await next(),undefined);
});

it('keeps observations measurable without assigning a goal or a gap',async t=>{
  const {chief,sqlite,count}=await fixture(t);
  const define={action:'define',...typed,direction:'neutral'};
  await chief('department',{action:'define',...wrong});
  assert.match(await chief('department',define,true),/neutral-metrics.sql/);
  sqlite.exec(load('metric-tree'));
  sqlite.exec(load('neutral-metrics'));
  await chief('department',define);
  await chief('department',define);
  await chief('department',value('Shop',0,1));
  const {metrics,counts}=await chief('department',{action:'metrics'});
  assert.deepEqual(counts,{met:0,missed:0,undecided:1});
  assert.equal(metrics.find((m:any)=>m.name===wrong.metric).direction,'down');
  assert.equal(metrics.find((m:any)=>m.name===typed.metric).direction,'neutral');
  const row=await standing(chief,'Shop');
  assert.equal(row.state,'no_target');
  assert.equal(row.value,0);
  assert.match(await chief('department',{...define,direction:'down'},true),/metric_conflict/);
  assert.match(await chief('department',{...define,metric:wrong.metric,unit:wrong.unit},true),/metric_conflict/);
  assert.match(await chief('department',{action:'target',metric:typed.metric,value:50,owner_words:'50%',approved_at:now},true),/cannot have targets/);
  assert.match(await chief('department',value('Shop',70,0,{numerator:7,denominator:10,causes:[{name:'A',count:7}]}),true),/no gap/);
  assert.throws(()=>sqlite.exec("INSERT INTO metric_targets(metric,starts,words,approved,recorder,created) SELECT id,1,'x',1,'x',1 FROM metrics WHERE observational=1"),/cannot have targets/);
  assert.equal(count('metric_targets'),0);
});

it('keeps nothing below the tree on Outcomes, and shows what stood there on the department pages',async t=>{
  const {sqlite,chief,typist,get,visit,issue} = await fixture(t);
  const today = '/ui/today?project='+encodeURIComponent(project), page = (role: string) => get('/ui/board?project='+encodeURIComponent(project)+'&dept='+role);
  for (const name of ['metric-tree','merged-pulls']) sqlite.exec(load(name));
  const ticket = await issue('Repair the parser');
  const signal = {signal_role:'Types',signal:'blue',target:'Every <place>'};
  const shift = (days: number) => sqlite.prepare('UPDATE mission_signals SET reported=reported-?').run(days*day);
  await typist('check',{...signal,progress:'First rule',evidence:'Run 1',percent:30}); shift(6);
  await typist('check',{...signal,progress:'Second rule',evidence:'Run 2',percent:50}); shift(1);
  assert.match(await get(today),/Progress by department/,'a project without a metric keeps its page');
  await typist('check',{...signal,progress:'Third rule',evidence:`${ticket} utf-8 https://github.com/sample/test/pull/8`,percent:42});
  for (const metric of [typed,wrong]) {
    await chief('department',{action:'define',...metric});
    await chief('department',{action:'arrange',metric:metric.metric,path:['Safe'],hypotheses:[]});
    await typist('department',{...value('app',metric === typed ? 50 : 5,0,metric === typed ? {numerator:5,denominator:10} : {}),metric:metric.metric,causes:[{name:'No type',count:5}]});
  }
  await chief('department',{action:'follow',metric:'Typed share',role:'Types',kind:'result',reason:'Mission'});
  sqlite.prepare('INSERT INTO merged_pull_scans VALUES(?,?,?)').run(project,Date.now(),'["example/repo"]');
  for (const [number,days] of [[1,0],[2,0],[3,3]] as const) sqlite.prepare('INSERT INTO merged_pulls VALUES(?,?,?,?,?,?)').run(project,'example/repo',number,Date.now()-days*day,'a'.repeat(40),'topic');

  for (const query of ['','&days=7']) {
    const html = await get(today+query);
    assert.match(html,/<h1>Outcomes[^]*<p class="purpose">Lead HQ<\/p>[^]*class="metric-tree/);
    assert.doesNotMatch(html,/Progress by department|Pull requests merged|共通する原因|outcome-tree|aria-label="Period"|自己報告|Third rule/);
  }
  const types = await page('Types');
  assert.match(types,/Mission report[^]*Third rule[^]*href="\/ui\/i\/[^]*PR #8[^]*達成率 <b>42%<\/b> <small>前日比 −8pt · 前週比 \+12pt<\/small>[^]*100%の基準　Every &lt;place&gt;/);
  assert.ok(types.includes(`href="/ui/i/${ticket}"`)); assert.ok(!types.includes('/ui/i/utf-8'));
  assert.match(types,/7日以内の前の報告 · 1<\/summary>[^]*Second rule<\/b> 50%[^]*Run 2/);
  assert.doesNotMatch(types,/Pull requests merged|共通する原因/);
  const top = await page('HQ');
  assert.match(top,/共通する原因[^]*<b>No type<\/b> <a href="\/ui\/today\?project=[^"]*#metric-\d">/);
  assert.match(top,/Pull requests merged[^]*<b>3本<\/b>[^]*7日間[^]*今日 <b>2本<\/b>/);
  const missing = [...top.matchAll(/#(metric-\d)"/g)].map(match => match[1]!), tree = await get(today);
  for (const id of missing) assert.ok(tree.includes(`id="${id}"`));
  assert.equal((await visit(today+'&days=7')).status,200);

  // A report without a percentage keeps the earlier estimate apart, and a new mission starts over.
  await typist('check',{signal_role:'Types',signal:'yellow',progress:'Fourth rule',evidence:'Run 4',need:'Time'});
  assert.match(await page('Types'),/Fourth rule[^]*達成率 <b>未報告<\/b> <small>前回 42%（\d\d\/\d\d）<\/small>[^]*前回の100%の基準　Every &lt;place&gt;[^]*前の報告 · 2/);
  await chief('team_role_update',{role:'Types',mission:'Another mission'});
  assert.match(await page('Types'),/未報告<\/span>[^]*達成率 <b>未報告<\/b> <small>前回 42%[^]*Every &lt;place&gt;/,'the last estimate is from before the newest report of the former mission');
  assert.match(await page('Types'),/未報告<\/span>[^]*担当・ミッション変更前<\/small> <b>Fourth rule/);
});
