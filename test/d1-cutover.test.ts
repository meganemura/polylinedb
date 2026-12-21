// Verifies cutover with real local stores and Git metadata. Cloud transport stays inside the fixture.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { chmodSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import test from 'node:test';
import { initializeStore, openStore } from "../src/local-store/index.ts";
import { executeOperation, parseOperation } from "../src/records/operations.ts";
import { executeMemoryOperation, parseMemoryOperation } from "../src/records/memories/memories.ts";
import { addConnection } from "../src/workspace/connections.ts";
import { rawToSnapshot, tables, additiveMerge } from '../scripts/d1-additive-merge.ts';
import { canonicalSnapshot } from "../src/records/persistence/snapshot.ts";
import { childLimits } from './fixtures/child-run.ts';
const executable=fileURLToPath(new URL('../scripts/d1-cutover.ts',import.meta.url));
const checkout=fileURLToPath(new URL('..',import.meta.url));
test('cutover requires a fixed plan and explicit apply flag',()=>{
 const result=spawnSync(process.execPath,[executable],{cwd:checkout,encoding:'utf8'});
 assert.equal(result.status,1);
 assert.match(result.stderr,/Usage: node scripts\/d1-cutover.ts --plan PRIVATE_JSON \(--dry-run \| --apply \| --resume\)/);
});
// Shell stubs exec fast under load, so a hanging stub reaches its limit and a quick one answers within it.
const hang='#!/bin/sh\nexec sleep 30\n';
const worker=`#!/bin/sh
if [ "$2" = versions ]; then echo '{"id":"fixed","bindings":[{"name":"DB","database_id":"00000000-0000-0000-0000-000000000000"}]}'
else echo '{"deployments":[{"versions":[{"version_id":"fixed","percentage":100}]}]}'; fi
`;
for(const [stubs,limit,message] of [
 [{cf:hang},'200','cf did not exit within 200 ms (ETIMEDOUT); inspect the private diagnostic'],
 [{cf:worker,pd:hang},'5000','pd --connection cloud context did not exit within 5000 ms (ETIMEDOUT); stderr: none'],
] as const)test(`cutover names the limit of a ${'pd' in stubs?'pd':'cf'} child that does not exit`,context=>{
 const root=realpathSync(mkdtempSync(join(tmpdir(),'pd-cutover-limit-')));
 context.after(()=>rmSync(root,{recursive:true,force:true}));
 const bin=join(root,'bin'),source=join(root,'source');mkdirSync(bin);mkdirSync(source);
 // exec keeps sleep as the stub process itself, so the limit's SIGTERM closes the output pipes.
 for(const [command,script] of Object.entries(stubs))writeFileSync(join(bin,command),script,{mode:0o700});
 const planPath=join(root,'plan.json');
 writeFileSync(planPath,JSON.stringify({profile:'test',accountId:'0'.repeat(32),databaseId:'00000000-0000-0000-0000-000000000000',workerId:'test',url:'https://test.invalid',connection:'cloud',sourceDirectory:source,receiptsDirectory:join(root,'receipts'),repositories:[root]}),{mode:0o600});
 const result=spawnSync(process.execPath,[executable,'--plan',planPath,'--apply'],{cwd:checkout,env:{...process.env,PATH:bin+':'+process.env.PATH,POLYLINEDB_D1_CHILD_LIMIT_MS:limit},encoding:'utf8'});
 assert.equal(result.status,1);
 assert.equal(result.stderr,`Cutover stopped. Read private receipts before recovery. ${message}\n`);
});
const cfStub=`#!/bin/sh
if [ "$1" = workers ] && [ "$2" = deployments ]; then
 if [ "$TEST_MODE" = staged ]; then version=active-old; else version=fixed; fi
 printf '{"deployments":[{"versions":[{"version_id":"%s","percentage":100}]}]}' "$version"
elif [ "$1" = workers ]; then printf '%s' '{"id":"fixed","bindings":[{"name":"DB","database_id":"00000000-0000-0000-0000-000000000000"}]}'
else exec "$TEST_NODE" "$TEST_D1" "$@"; fi
`;
const pdStub=`#!/bin/sh
for argument in "$@"; do if [ "$argument" = actor ]; then printf '%s' '{"actor":"test"}'; exit 0; fi; done
exec "$TEST_NODE" "$TEST_CLI" "$@"
`;
const d1Query=`import {DatabaseSync} from 'node:sqlite';
import {readFileSync,writeFileSync} from 'node:fs';
const args=process.argv.slice(2);
const path=args[args.indexOf('--batch')+1].slice(1), statements=JSON.parse(readFileSync(path,'utf8'));
const db=new DatabaseSync(process.env.TEST_CLOUD);db.exec('PRAGMA foreign_keys=ON;BEGIN IMMEDIATE');
const results=[];
if(path.endsWith('/merge-batch.json')&&process.env.TEST_MODE==='refused')statements.push({sql:'SELECT * FROM a_table_that_is_not_there',params:[]});
try{for(const s of statements){const q=db.prepare(s.sql);results.push({success:true,results:q.all(...s.params)});}db.exec('COMMIT');}catch(e){db.exec('ROLLBACK');throw e;}finally{db.close();}
if(path.endsWith('/merge-batch.json')&&process.env.TEST_MODE==='lost')process.exit(1);
if(path.endsWith('/merge-batch.json')&&process.env.TEST_MODE==='killed'){process.kill(process.ppid,'SIGKILL');process.exit(1);}
if(path.endsWith('/cloud-after-batch.json')&&process.env.TEST_MODE==='cas'){
 const c=JSON.parse(readFileSync(process.env.TEST_CONFIG,'utf8'));c.project='changed';writeFileSync(process.env.TEST_CONFIG,JSON.stringify(c));
}
if(path.endsWith('/cloud-after-batch.json')&&process.env.TEST_MODE==='stale')writeFileSync(process.env.TEST_CONFIG+'.migration.tmp','foreign recovery artifact');
process.stdout.write(JSON.stringify(results));
`;
test('cutover routes named local stores and linked worktrees, retires uncertain writes, and preserves concurrent defaults',async context=>{
const base=realpathSync(mkdtempSync(join(tmpdir(),'pd-cutover-test-')));
context.after(()=>rmSync(base,{recursive:true,force:true}));
const outcomes=[];
for(const mode of ['success','lost','cas','staged','stale','dry','refused','killed']){
 const root=join(base,mode);mkdirSync(root,{mode:0o700});
 const bin=join(root,'bin');mkdirSync(bin,{mode:0o700});
 for(const [command,script] of [['cf',cfStub],['pd',pdStub]] as const){writeFileSync(join(bin,command),script);chmodSync(join(bin,command),0o700);}
 const d1=join(root,'d1-query.mjs');writeFileSync(d1,d1Query,{mode:0o600});
 const source=join(root,'source');mkdirSync(source,{mode:0o700});
 const location={directory:source,cwd:checkout};const {database_path:sourcePath}=initializeStore(location);
 const store=openStore(location);
 await executeOperation(store.db,parseOperation({op:'create',prefix:'test',request_id:randomUUID(),tool:'review',project:'test',body:'Synthetic source'}),'original');
 await executeOperation(store.db,parseOperation({op:'comment',id:'test-1',body:'Synthetic comment'}),'original');
 await executeMemoryOperation(store.db,parseMemoryOperation({op:'memory_create',prefix:'test',request_id:randomUUID(),project:'test',title:'Synthetic memory',body:'Preserve memory attribution'}),'original');
 // A team in the middle of its work: a lease, a waiting handoff, an open question, a decision, and unread notifications.
 const session=randomUUID();
 const team=(value:Record<string,unknown>)=>executeOperation(store.db,parseOperation({project:'test',request_id:randomUUID(),...value}),'original') as Promise<any>;
 for(const slug of ['builder','reviewer'])await team({op:'role_put',slug,title:slug,charter:slug});
 await team({op:'team_start',target:'test-1',session_id:session});
 await team({op:'team_update',work_id:'test-1',session_id:session,role:'builder',note:'Halfway',knowledge:{kind:'decision',summary:'Keep the parser'}});
 await team({op:'team_ask',work_id:'test-1',session_id:session,from_role:'builder',to_role:'reviewer',body:'Which format?'});
 const handoff=(await team({op:'team_handoff',work_id:'test-1',session_id:session,from_role:'builder',to_role:'reviewer',next_step:'Review it'})).request.id;
 store.close();
 const db=new DatabaseSync(sourcePath);
 const before=Object.fromEntries(tables.map(t=>[t,db.prepare('SELECT * FROM '+t).all()]));db.close();
 const cloudLocation={directory:join(root,'cloud'),cwd:checkout};
 const {database_path:cloudPath}=initializeStore(cloudLocation);const cloudStore=openStore(cloudLocation);
 await executeOperation(cloudStore.db,parseOperation({op:'create',prefix:'cloud',request_id:randomUUID(),tool:'review',project:'test',body:'Existing cloud record'}),'cloud-author');cloudStore.close();
 const cloud=new DatabaseSync(cloudPath);const baseline=Object.fromEntries(tables.map(t=>[t,cloud.prepare('SELECT * FROM '+t).all()]));cloud.close();
 const expected=additiveMerge({source:before,destination:baseline}).expectedSnapshot;
 const configHome=join(root,'xdg');mkdirSync(configHome,{mode:0o700});
 addConnection('named-local',{kind:'local',data_dir:source},{...process.env,XDG_CONFIG_HOME:configHome});
 addConnection('cloud',{kind:'cloud',url:'https://test.invalid'},{...process.env,XDG_CONFIG_HOME:configHome});
 const repository=join(root,'repo');mkdirSync(repository);
 const git=(args:string[])=>execFileSync('git',['-C',repository,...args],{encoding:'utf8'});
 git(['init','-q']);git(['-c','user.name=Test','-c','user.email=test@example.invalid','-c','commit.gpgsign=false','commit','--allow-empty','-qm','Fixture']);
 const linked=join(root,'linked');git(['worktree','add','-q','-b','linked',linked]);
 const alias=join(root,'repo-alias');symlinkSync(repository,alias,'dir');
 const configPath=join(repository,'.git','polylinedb.json');
 const config={version:3,connection:'named-local',tool:'review',project:'test',prefix:'test',actor:'original'};
 writeFileSync(configPath,JSON.stringify(config),{mode:0o600});
 const receipts=join(root,'receipts'),planPath=join(root,'plan.json');
 writeFileSync(planPath,JSON.stringify({profile:'test',accountId:'0'.repeat(32),databaseId:'00000000-0000-0000-0000-000000000000',workerId:'test',url:'https://test.invalid',connection:'cloud',sourceDirectory:source,receiptsDirectory:receipts,repositories:[alias,repository]}),{mode:0o600});
 const operator=(action:string,mode:string)=>spawnSync(process.execPath,[executable,'--plan',planPath,action],{cwd:checkout,env:{...process.env,PATH:bin+':'+process.env.PATH,XDG_CONFIG_HOME:configHome,TEST_NODE:process.execPath,TEST_D1:d1,TEST_CLI:join(checkout,'src','cli.ts'),TEST_CLOUD:cloudPath,TEST_CONFIG:configPath,TEST_MODE:mode,POLYLINEDB_D1_CHILD_LIMIT_MS:String(childLimits.startMs+childLimits.runMs)},encoding:'utf8',maxBuffer:1024*1024});
 const stored=(path:string)=>{const opened=new DatabaseSync(path);try{return Object.fromEntries(tables.map(t=>[t,opened.prepare('SELECT * FROM '+t).all()]));}finally{opened.close();}};
 const same=(path:string,rows:Parameters<typeof rawToSnapshot>[0])=>assert.equal(canonicalSnapshot(rawToSnapshot(stored(path))),canonicalSnapshot(rawToSnapshot(rows)));
 /** Ages the receipts past the wait that lets a sent batch end. */
 const settle=()=>{for(const name of ['state-prepared.json','merge-batch.json'])utimesSync(join(receipts,name),new Date(0),new Date(0));};
 if(mode==='dry'){
  const planned=operator('--dry-run',mode);assert.equal(planned.status,0,planned.stderr);
  const answer=JSON.parse(planned.stdout);
  assert.deepEqual([answer.result,answer.counts.added.issues,answer.counts.added.team_requests,answer.configurations,answer.checkouts],['DRY_RUN',1,2,1,2]);
  same(sourcePath,before);same(cloudPath,baseline);assert.deepEqual(JSON.parse(readFileSync(configPath,'utf8')),config);
  const nothing=operator('--resume',mode);assert.equal(nothing.status,1);assert.match(nothing.stderr,/changed neither store/);
  outcomes.push({mode,result:'VERIFIED'});continue;
 }
 const result=operator('--apply',mode);
 if(mode==='killed')assert.equal(result.signal,'SIGKILL');
 else assert.equal(result.status,mode==='success'?0:1,result.stderr);
 if(mode==='refused'){
  // The cloud took nothing, so the source takes writes again and a new run goes through.
  same(cloudPath,baseline);
  const early=operator('--resume','success');assert.equal(early.status,1);assert.match(early.stderr,/Wait three minutes/);
  settle();
  const undone=operator('--resume','success');assert.equal(undone.status,0,undone.stderr);assert.equal(JSON.parse(undone.stdout).result,'RESTORED');
  same(sourcePath,before);assert.deepEqual(JSON.parse(readFileSync(configPath,'utf8')),config);
  const writable=new DatabaseSync(sourcePath);writable.exec('UPDATE counters SET last_number=last_number');writable.close();
  rmSync(receipts,{recursive:true});
  const again=operator('--apply','success');assert.equal(again.status,0,again.stderr);
  same(cloudPath,stored(cloudPath));assert.equal(canonicalSnapshot(rawToSnapshot(stored(cloudPath))),canonicalSnapshot(expected));
  outcomes.push({mode,result:'VERIFIED'});continue;
 }
 if(mode==='lost'||mode==='killed'){
  // The cloud holds the whole transfer although its answer, or the operator, was lost: resuming finishes it once.
  settle();
  const finished=operator('--resume','success');assert.equal(finished.status,0,finished.stderr);assert.equal(JSON.parse(finished.stdout).result,'VERIFIED');
  assert.deepEqual(JSON.parse(readFileSync(configPath,'utf8')),{...config,connection:'cloud'});
  const twice=operator('--resume','success');assert.equal(twice.status,0,twice.stderr);
 }
 if(mode==='staged'){
  assert.match(result.stderr,/Latest Worker version is not the active deployment/);
  const unchanged=new DatabaseSync(sourcePath);
  assert.equal(unchanged.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='trigger' AND name LIKE 'polylinedb_retired_%'").get()?.n,0);
  const unchangedRows=Object.fromEntries(tables.map(t=>[t,unchanged.prepare('SELECT * FROM '+t).all()]));unchanged.close();
  assert.equal(canonicalSnapshot(rawToSnapshot(unchangedRows)),canonicalSnapshot(rawToSnapshot(before)));
  assert.deepEqual(JSON.parse(readFileSync(configPath,'utf8')),config);
  const untouchedCloud=new DatabaseSync(cloudPath);
  const unchangedCloud=Object.fromEntries(tables.map(t=>[t,untouchedCloud.prepare('SELECT * FROM '+t).all()]));untouchedCloud.close();
  assert.equal(canonicalSnapshot(rawToSnapshot(unchangedCloud)),canonicalSnapshot(rawToSnapshot(baseline)));
  outcomes.push({mode,result:'VERIFIED'});continue;
 }
 const retired=new DatabaseSync(sourcePath);assert.equal(retired.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='trigger' AND name LIKE 'polylinedb_retired_%'").get()?.n, tables.length*3);assert.throws(()=>retired.exec('UPDATE counters SET last_number=last_number'),/retired/);retired.close();
 const remote=new DatabaseSync(cloudPath);const after=Object.fromEntries(tables.map(t=>[t,remote.prepare('SELECT * FROM '+t).all()]));remote.close();
 assert.equal(canonicalSnapshot(rawToSnapshot(after)),canonicalSnapshot(expected));
 const actual=JSON.parse(readFileSync(configPath,'utf8'));
 if(mode==='success'){
  // The team goes on in the cloud: the old lease no longer holds, and the waiting handoff is accepted there.
  const next=openStore(cloudLocation);
  const act=(value:Record<string,unknown>)=>executeOperation(next.db,parseOperation({project:'test',...value}),'cloud-author') as Promise<any>;
  const joined=(await act({op:'team_context',role:'reviewer'})).team_context;
  assert.deepEqual([joined.requests.incoming.length,joined.knowledge.length,joined.notifications.unread_count],[2,1,2]);
  assert.equal(joined.work.find((work:{id:string})=>work.id==='test-1').claim_state,'invalidated');
  await assert.rejects(act({op:'team_update',work_id:'test-1',session_id:session,note:'Late',request_id:randomUUID()}),{code:'claim_required'});
  const accepted=await act({op:'team_start',target:handoff,role:'reviewer',session_id:randomUUID(),request_id:randomUUID()});
  assert.equal(accepted.request.state,'accepted');next.close();
  assert.deepEqual(actual,{...config,connection:'cloud'});
  const complete=JSON.parse(readFileSync(join(receipts,'complete.json'),'utf8'));assert.equal(complete.checkouts,2);assert.equal(complete.configurations,1);
 }else if(mode==='cas'){assert.equal(actual.project,'changed');assert.equal(actual.connection,'named-local');}
 else if(mode==='stale'){assert.deepEqual(actual,config);assert.equal(readFileSync(configPath+'.migration.tmp','utf8'),'foreign recovery artifact');}
 else if(mode==='lost')assert.deepEqual(JSON.parse(readFileSync(join(receipts,'failure-state.json'),'utf8')),{cloudAttempted:true,sourceRetired:true});
 outcomes.push({mode,result:'VERIFIED'});
}
assert.deepEqual(outcomes.map(o=>o.mode),['success','lost','cas','staged','stale','dry','refused','killed']);
});
