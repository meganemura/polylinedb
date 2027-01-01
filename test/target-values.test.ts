import { it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { storageOf } from 'solarsql/node';
import { collectTargetValues,coverageSamples,renameSamples } from '../src/service/target-values.ts';
import type { SqlExecutor } from '../src/records/store/sql.ts';

const source={project:'example',repository:'example/measurements',from:1,subjects:{app:'App'},
  rename:{metric:'Free names',version:1,scarpFlags:[],callFlags:['--exact-joins']},coverage:{metric:'Values',version:1}};
const pin='a'.repeat(40),sha='b'.repeat(40),target='app',measured_at='2025-12-01T00:00:00Z';
const now=Date.parse(measured_at)+1000;
const value_coverage={typed:2,total:3,files:7,unread:0,templates_left_out:1,percentage:66.66,
  measured_at,infer_types:true,check_tests:true};
const generation={target,pin,sha,versions:{ruby:'4.0'},value_coverage};
const all={tydy_failed:0,methods:6,fixed_names:2,free_renamable:3,share_of_free:0.75,
  switches:['infer_types','check_templates','check_tests','check_db']};
const run='2025-12-01T0000Z-bbbbbbb';
const kpi={run,sigfactory:sha,targets:{app:{status:0,renamable_tests:{scarp_flags:['--exact-joins']},scarp:{version:'1.2',flags:[]},kpi:{version:1,everything_on:all}}}};
const checked={status:0,asked:6,tydy_failed:0,fixed_names:2,free_renamable:3};
const index=[{run,sigfactory:sha,targets:{app:{status:0,renamable_tests:checked,target_commit:pin,target_patch:'da9bb43d3e5b'}}}];

it('requires a complete test-inclusive rename run in both saved sources',()=>{
  const read=(fields:object,saved:unknown=checked)=>{
    const app=kpi.targets.app;
    const row={...kpi,targets:{app:{...app,kpi:{...app.kpi,rename:all,everything_on:{...all,...fields}}}}};
    const meta={...index[0],targets:{app:{...index[0].targets.app,renamable:checked,renamable_tests:saved}}};
    return renameSamples(source,pin,JSON.stringify(row),JSON.stringify([meta]),now);
  };
  for (const tydy_failed of [undefined,null,'0',false,1,-1]) {
    assert.deepEqual(read({tydy_failed}),[]);
    assert.deepEqual(read({},{...checked,tydy_failed}),[]);
  }
  for (const mismatch of [{status:1},{asked:7},{fixed_names:3},{free_renamable:4}])
    assert.deepEqual(read({},{...checked,...mismatch}),[]);
  assert.deepEqual(read({},null),[]);
  assert.deepEqual(read({methods:2,free_renamable:0,share_of_free:0},{...checked,asked:2,free_renamable:0}),[]);
  const [zero]=read({free_renamable:0,share_of_free:0},{...checked,free_renamable:0});
  assert.equal(zero.value,0);
  assert.match(zero.evidence,/asked=6 fixed_names=2 tydy_failed=0/);
});

it('keeps different Scarp settings apart at the same commit',async()=>{
  for (const flags of [undefined,[],['--other'],['--exact-joins','--other']]) {
    const app={...kpi.targets.app,renamable:{scarp_flags:['--exact-joins']},renamable_tests:{scarp_flags:flags}};
    assert.deepEqual(renameSamples(source,pin,JSON.stringify({...kpi,targets:{app}}),JSON.stringify(index),now),[]);
  }
  const flags=['--split-arguments'];
  const configured={...source,rename:{...source.rename,scarpFlags:flags}};
  const read=(actual:string[])=>renameSamples(configured,pin,JSON.stringify({...kpi,targets:{
    app:{...kpi.targets.app,scarp:{version:'1.2',flags:actual}},
  }}),JSON.stringify(index),now);
  assert.equal(read(flags).length,1);
  assert.match(read(flags)[0].options,/scarp=--split-arguments calls=--exact-joins /);
  assert.deepEqual(read([]),[]);
  assert.deepEqual(read(['--split-arguments','--narrow-values','--untyped-answers']),[]);
  for(const scarpFlags of [undefined,'--exact-joins',[42]]) {
    for (const override of [{scarpFlags},{callFlags:scarpFlags}]) {
      const config=JSON.stringify({...source,rename:{...source.rename,...override}});
      await assert.rejects(collectTargetValues({batch:async()=>[]},config,async()=>assert.fail('unexpected fetch')),/Invalid metric source/);
    }
  }
});

it('takes only complete test-inclusive measurements and records explicit failure separately',()=>{
  const values=(v:unknown)=>coverageSamples(source,pin,JSON.stringify({...generation,on:{value_coverage},value_coverage:v}),now);
  for (const v of [undefined,{...value_coverage,unread:1},{...value_coverage,percentage:66.67},
    {...value_coverage,check_tests:false},{...value_coverage,total:0},{...value_coverage,infer_types:false}])
    assert.equal(values(v).length,0);
  assert.equal(values({...value_coverage,typed:0,percentage:0})[0].value,0);
  const [failed]=values({measured_at,infer_types:true,check_tests:true,reason:'stats_failed'});
  assert.equal(failed.value,undefined);
  assert.equal(failed.reason,'stats_failed');
  const bad=structuredClone(kpi),meta=structuredClone(index);
  bad.targets.app.status=meta[0].targets.app.status=1;
  Object.assign(bad.targets.app.kpi.everything_on,{share_of_free:null,reasons:{share_of_free:'run failed'}});
  const [failure]=renameSamples(source,pin,JSON.stringify(bad),JSON.stringify(meta),now);
  assert.equal(failure.reason,'run failed');
  assert.equal(failure.value,undefined);
  assert.match(failure.options,/patch=da9bb43d3e5b$/);
  meta[0].targets.app.target_patch='invalid patch';
  assert.deepEqual(renameSamples(source,pin,JSON.stringify(bad),JSON.stringify(meta),now),[]);
  assert.deepEqual(renameSamples(source,pin,JSON.stringify(bad),JSON.stringify(index),now),[]);
});

it('pins source files and preserves metric versions, provenance and retractions across retries',async t=>{
  const sqlite=new DatabaseSync(':memory:');
  t.after(()=>sqlite.close());
  for (const name of ['agent-rooms','pd-run','metrics'])
    sqlite.exec(readFileSync(new URL('../migrations/'+name+'.sql',import.meta.url),'utf8'));
  const storage=storageOf(sqlite);
  const db:Pick<SqlExecutor,'batch'>={batch:async statements=>statements.map(s=>({rows:storage.sql.exec(s.sql,...s.params).toArray()}))};
  for(const [id,name] of [[1,'Free names'],[2,'Values']] as const){
    sqlite.prepare("INSERT INTO metrics VALUES (?,'example',?,'test','%','up',7,0)").run(id,name);
    sqlite.prepare("INSERT INTO metric_methods VALUES (?,1,'method','tester',0)").run(id);
  }
  const read=async(url:RequestInfo|URL,options?:RequestInit)=>{
    assert.equal(options?.redirect,'manual');
    assert.equal(new Headers(options?.headers).has('Authorization'),false);
    if (String(url)==='https://api.github.com/repos/example/measurements/branches/targets') return Response.json({commit:{sha:pin}});
    assert.ok(String(url).startsWith('https://raw.githubusercontent.com/example/measurements/'+pin+'/'));
    return Response.json(String(url).endsWith('kpi.jsonl')?kpi:String(url).endsWith('index.json')?index:generation);
  };
  const collect=()=>collectTargetValues(db,JSON.stringify(source),read,now);
  assert.equal(await collect(),2);
  assert.equal(await collect(),0);
  const results=sqlite.prepare('SELECT * FROM metric_values ORDER BY metric').all();
  assert.deepEqual(results.map(x=>x.value),[75,66.66]);
  assert.match(String(results[0].options),/patch=da9bb43d3e5b$/);
  assert.match(String(results[0].evidence),/free_renamable \(may include conditional permissions\)/);
  assert.equal(results[1].revision,pin);
  assert.ok(String(results[1].tools).includes(sha));
  sqlite.exec("UPDATE metric_values SET retracted=1,retraction='bad',retracted_by='tester'");
  assert.equal(await collect(),0);
  sqlite.exec("INSERT INTO metric_methods VALUES(1,2,'other','tester',1)");
  assert.equal(await collect(),0);
});
