/** Verifies mission reviews over authenticated MCP: who is asked, who may answer, and what the Board shows. */
import { readFileSync } from 'node:fs';
import { it, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { storageOf } from 'solarsql/node';
import { createAccessVerifier } from '../src/service/access.ts';
import { handleRequest } from '../src/service/index.ts';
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

const migrations = ['agent-rooms','pd-run','role-mission','opening-term','room-projects','team-retirement','agent-aliases','forums','agent-relief','agent-reports','role-practices','practice-archive','mission-signals','mission-distance','board-pull-requests','agent-faces'];
const project = 'test/review';
const main = (page: string) => page.slice(page.indexOf('<main'));

// HQ leads Build and Docs, and Build leads Parser.
async function team(t: TestContext) {
  const {sqlite,env} = makeWorkerEnv();
  t.after(()=>sqlite.close());
  for (const file of migrations) sqlite.exec(readFileSync(new URL(`../migrations/${file}.sql`,import.meta.url),'utf8'));
  const jwt = await makeJwt('alice');
  const register = async (agent: string) => {
    const session_id = randomUUID();
    const call = async (name: string, args: Record<string,unknown> = {}, refused = false) => {
      const response = await handleRequest(new Request('https://pd.example/mcp',{
        method:'POST',headers:{'content-type':'application/json',accept:'application/json, text/event-stream',
          'mcp-protocol-version':'2025-11-25','cf-access-jwt-assertion':jwt},
        body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:{project,session_id,...args}}}),
      }),env,authenticate);
      const json = await response.json() as any;
      assert.equal(json.result?.isError,refused,JSON.stringify(json));
      return refused ? JSON.stringify(json.result) : json.result.structuredContent;
    };
    await call('agent_register',{agent,kind:'claude',room:'general'});
    return call;
  };
  const post = (body: Record<string,string>) => handleRequest(new Request('https://pd.example/ui/board?project='+encodeURIComponent(project),{
    method:'POST',headers:{origin:'https://pd.example','cf-access-jwt-assertion':jwt},body:new URLSearchParams(body)}),env,authenticate);
  const html = async (dept: string) => main(await (await handleRequest(new Request('https://pd.example/ui/board?project='+encodeURIComponent(project)+'&dept='+encodeURIComponent(dept),{
    headers:{'cf-access-jwt-assertion':jwt}}),env,authenticate)).text());
  const chief = await register('chief'), build = await register('build'), docs = await register('docs'), parser = await register('parser');
  const role = async (name: string, parent: string | undefined, member: typeof chief) => {
    const {id} = await chief('team_role_define',{role:name,purpose:name,mission:'Lead '+name,...(parent ? {parent} : {})});
    assert.equal((await post({job:String(id),decision:'approve'})).status,303);
    await member('team_role_join',{role:name});
  };
  await role('HQ',undefined,chief);
  await role('Build','HQ',build);
  await role('Docs','HQ',docs);
  await role('Parser','Build',parser);
  const review = async (call: typeof chief) => (await call('pd_run')).mission_reviews?.[0];
  return {sqlite,register,post,html,chief,build,docs,parser,review};
}

it('asks each role once per round and passes an unchanged mission down',async t=>{
  const {chief,build,docs,parser,review,html,sqlite} = await team(t);
  assert.equal((await chief('pd_run')).mission_reviews_below,undefined);
  const asked = await chief('team_mission_review',{action:'ask',role:'HQ',reason:'Weekly look'});
  assert.deepEqual(asked.asked.sort(),['Build','Docs']);
  assert.equal(await review(parser),undefined,'the level below waits for its own leader above');
  assert.match(await chief('team_mission_review',{action:'ask',role:'HQ'},true),/round is still open/);

  const inbox = await build('inbox');
  assert.deepEqual(inbox.messages.map((m: any)=>[m.writer,m.kind,m.urgency]),[['chief','request','break']]);
  assert.match(inbox.messages[0].body,/Build.*HQ.*見直しの依頼.*Weekly look/);
  const mine = await review(build);
  assert.deepEqual([mine.role,mine.message,mine.missions_above],['Build',inbox.messages[0].id,[{role:'HQ',mission:'Lead HQ'}]]);

  // The message cannot be closed without an answer.
  assert.match(await build('request_update',{message:mine.message,state:'done'},true),/Answer mission review/);
  assert.match(await build('request_update',{messages:[mine.message],state:'done'},true),/Answer mission review.*declined/);
  assert.match(await build('check',{finished:true,done_messages:[mine.message]},true),/Answer mission review/);
  await build('request_update',{message:mine.message,state:'started',expected:Date.now()+60000});

  const kept = await build('team_mission_review',{action:'keep',message:mine.message,reason:'Still right'});
  assert.deepEqual(kept.asked,['Parser']);
  assert.match(await build('team_mission_review',{action:'keep',message:mine.message,reason:'Again'},true),/already answered/);
  assert.equal(await review(build),undefined);
  assert.equal((await build('pd_run')).requests.length,0);

  const last = await review(parser);
  assert.deepEqual(last.missions_above.map((m: any)=>m.role),['HQ','Build']);
  assert.match((await parser('inbox')).messages[0].body,/Build.*変更なし.*Still right/);
  assert.match(await html('HQ'),/回答 1 \/ 3/);
  await docs('team_mission_review',{action:'keep',message:(await review(docs)).message,reason:'Fine'});
  assert.deepEqual((await parser('team_mission_review',{action:'keep',message:last.message,reason:'Fine'})).asked,[]);
  assert.match(await html('HQ'),/回答 3 \/ 3/);
  assert.equal((await chief('pd_run')).mission_reviews_below,undefined);
  assert.equal(sqlite.prepare("SELECT count(*) AS n FROM room_messages WHERE send_key GLOB 'mission-review:*'").get()!.n,3);
  assert.deepEqual((await chief('team_mission_review',{action:'ask',role:'HQ'})).asked.sort(),['Build','Docs'],'the next round can start');
});

it('starts a round when the owner saves the top mission, and replaces a request that is still open',async t=>{
  const {post,build,docs,parser,review,html,sqlite} = await team(t);
  const save = (previous: string, rootMission: string) => post({role:'HQ',previous,rootMission});
  assert.equal((await save('Lead HQ','Ship the first version')).status,303);
  const first = await review(build);
  assert.equal((await save('Lead HQ','Ship the first version')).status,303);
  assert.equal((await review(build)).message,first.message,'sending the form twice asks once');
  assert.equal((await save('Ship the first version','Ship the second version')).status,303);
  const second = await review(build);
  assert.notEqual(second.message,first.message);
  assert.equal((await build('inbox')).messages.filter((m: any)=>m.kind==='request').length,1);
  assert.match(await build('team_mission_review',{action:'keep',message:first.message,reason:'Old'},true),new RegExp('newer mission review #'+second.message));
  assert.equal(second.missions_above[0].mission,'Ship the second version');
  const page = await html('HQ');
  assert.match(page,/Ship the first version[^]*Ship the second version/,'the former text stays readable');
  assert.match(page,/回答 0 \/ 3/);
  assert.equal(await review(parser),undefined);
  assert.ok(await review(docs));
  assert.equal(sqlite.prepare("SELECT count(*) AS n FROM room_delivery WHERE state IN ('delivered','started')").get()!.n,2);
});

it('sends a draft to the leader above, whose update answers and asks the next level',async t=>{
  const {chief,build,parser,review,html} = await team(t);
  await chief('team_mission_review',{action:'ask',role:'HQ'});
  const {message} = await review(build);
  assert.match(await build('team_mission_review',{action:'propose',message,mission:'Lead Build',reason:'Same'},true),/Use action keep/);
  assert.match(await parser('team_mission_review',{action:'propose',message,mission:'Mine',reason:'No'},true),/Only the leader/);
  const draft = await build('team_mission_review',{action:'propose',message,mission:'Build small parts',reason:'Smaller first'});
  assert.equal(draft.sent_to,'chief');
  const second = await build('team_mission_review',{action:'propose',message,mission:'Build small parts well',reason:'Clearer'});
  const waiting = (await chief('pd_run'));
  assert.deepEqual(waiting.requests.map((r: any)=>r.id),[second.proposal],'a second draft replaces the first');
  assert.ok(waiting.requests[0].body.includes('#'+message+' ') && /Clearer[^]*Build small parts well/.test(waiting.requests[0].body),waiting.requests[0].body);
  assert.equal(waiting.mission_reviews_below.find((r: any)=>r.role==='Build').proposal,second.proposal);
  assert.equal((await build('pd_run')).requests.length,0,'the leader has done its part');
  assert.match(await html('Build'),/変更案/);
  await chief('inbox');
  assert.match(await chief('request_update',{message:second.proposal,state:'done'},true),/Answer mission review/);
  const updated = await chief('team_role_update',{role:'Build',mission:'Build small parts well',reason:'Clearer'});
  assert.deepEqual(updated.asked,['Parser']);
  assert.equal((await chief('pd_run')).requests.length,0);
  assert.match((await parser('inbox')).messages[0].body,/Build.*ミッションが変わりました.*Clearer/);
  const page = await html('Build');
  assert.match(page,/Lead Build[^]*Build small parts well/);
});

it('lets a leader above keep the mission instead of taking the draft',async t=>{
  const {chief,build,parser,review} = await team(t);
  await chief('team_mission_review',{action:'ask',role:'HQ'});
  const {message} = await review(build);
  await build('team_mission_review',{action:'propose',message,mission:'Other',reason:'Try'});
  assert.deepEqual((await chief('team_mission_review',{action:'keep',message,reason:'Not now'})).asked,['Parser']);
  assert.ok(await review(parser));
  assert.equal((await chief('pd_run')).requests.length,0);
});

it('asks the nearest working leader above about a paused or vacant role',async t=>{
  const {chief,build,parser,review} = await team(t);
  await chief('team_relief',{action:'pause',member:'build',reason:'Out of usage'});
  const {id} = await chief('team_role_define',{role:'Empty',parent:'Build',purpose:'Nobody yet',mission:'Lead Empty'});
  await chief('pd_run');
  await chief('team_mission_review',{action:'ask',role:'HQ'});
  assert.ok(id);
  const mine = (await chief('pd_run')).mission_reviews;
  assert.deepEqual(mine.map((r: any)=>r.role),['Build']);
  const asked = await chief('team_mission_review',{action:'keep',message:mine[0].message,reason:'Paused, still right'});
  assert.deepEqual(asked.asked,['Parser']);
  assert.ok(await review(parser));
  assert.equal(await review(build),undefined);
});

it('passes over a role that nobody has joined',async t=>{
  const {chief,build,post,review} = await team(t);
  const {id} = await chief('team_role_define',{role:'Empty',parent:'Build',purpose:'Nobody yet',mission:'Lead Empty'});
  assert.equal((await post({job:String(id),decision:'approve'})).status,303);
  await chief('team_mission_review',{action:'ask',role:'HQ'});
  await build('team_mission_review',{action:'keep',message:(await review(build)).message,reason:'Fine'});
  const open = (await build('pd_run')).mission_reviews;
  assert.deepEqual(open.map((r: any)=>[r.role,r.missions_above.length]),[['Empty',2]],'the leader above answers for it');
});

it('leaves a round alone when no mission changed, and refuses everyone without the role',async t=>{
  const {chief,build,docs,parser,review,sqlite} = await team(t);
  const count = () => sqlite.prepare("SELECT count(*) AS n FROM room_messages WHERE send_key GLOB 'mission-*'").get()!.n;
  await chief('team_role_update',{role:'Build',purpose:'Other duties'});
  await chief('team_role_update',{role:'Build',mission:'Lead Build'});
  assert.equal(count(),0);
  assert.match(await build('team_mission_review',{action:'ask',role:'HQ'},true),/Only the current leader/);
  assert.match(await docs('team_mission_review',{action:'ask',role:'Docs'},true),/no role below/);
  await build('team_role_update',{role:'Build',mission:'Self edit'},true);
  assert.equal(count(),0,'a refused update asks nobody');
  await chief('team_mission_review',{action:'ask',role:'HQ'});
  const {message} = await review(build);
  await docs('team_mission_review',{action:'keep',message,reason:'Not mine'},true);
  await parser('team_mission_review',{action:'keep',message,reason:'Not mine'},true);
  assert.match(await build('team_mission_review',{action:'keep',message},true),/keep needs message and reason/);
  await build('team_mission_review',{action:'ask',role:'Build'},true);
  assert.equal((await review(build)).message,message);
  // A leader in the middle can change a role below it at any time. Only the next level is asked.
  const changed = await chief('team_role_update',{role:'Parser',mission:'Parse faster'});
  assert.equal(changed.asked,undefined);
});

it('leaves a role out of the count when it was added after the round',async t=>{
  const {chief,build,docs,parser,review,html,post} = await team(t);
  await chief('team_mission_review',{action:'ask',role:'HQ'});
  for (const call of [build,docs,parser]) await call('team_mission_review',{action:'keep',message:(await review(call)).message,reason:'Fine'});
  const {id} = await chief('team_role_define',{role:'Later',parent:'HQ',purpose:'New',mission:'Lead Later'});
  assert.equal((await post({job:String(id),decision:'approve'})).status,303);
  assert.match(await html('HQ'),/回答 3 \/ 3/);
});

const openCopies = (sqlite: DatabaseSync) => sqlite.prepare(`SELECT substr(m.topic,16) AS role,a.name FROM room_delivery d JOIN room_messages m ON m.id=d.message
  JOIN agent_tags a ON a.id=d.reader WHERE m.topic GLOB 'mission-review:*' AND d.state IN ('delivered','started') ORDER BY 1,2`).all().map(r=>r.role+':'+r.name);

it('asks the moved roles when a merge passes over an answer that is still open',async t=>{
  const {chief,build,docs,parser,review,html,sqlite} = await team(t);
  await chief('team_mission_review',{action:'ask',role:'HQ'});
  await docs('team_mission_review',{action:'keep',message:(await review(docs)).message,reason:'Fine'});
  await docs('team_reorganize',{source:'Build',destination:'Docs',action:'merge',reason:'Not mine'},true);
  assert.deepEqual(openCopies(sqlite),['Build:build'],'a refused merge asks nobody');
  await build('inbox');
  await chief('team_reorganize',{source:'Build',destination:'Docs',action:'merge',reason:'One team'});
  assert.deepEqual(openCopies(sqlite),['Parser:parser'],'the request of the merged role left the inbox');
  assert.match(await html('HQ'),/回答 1 \/ 2/);
  const last = await review(parser);
  assert.deepEqual(last.missions_above.map((m: any)=>m.role),['HQ','Docs']);
  await parser('team_mission_review',{action:'keep',message:last.message,reason:'Fine'});
  assert.match(await html('HQ'),/回答 2 \/ 2 · <b>すべて回答済み/);
});

it('waits for the new parent after a merge, and asks a moved role once per round',async t=>{
  for (const answered of [false,true]) {
    const {chief,build,docs,parser,review,html,sqlite} = await team(t);
    await chief('team_mission_review',{action:'ask',role:'HQ'});
    if (answered) {
      await build('team_mission_review',{action:'keep',message:(await review(build)).message,reason:'Fine'});
      await parser('team_mission_review',{action:'keep',message:(await review(parser)).message,reason:'Fine'});
    }
    await chief('team_reorganize',{source:'Build',destination:'Docs',action:'merge',reason:'One team'});
    assert.deepEqual(openCopies(sqlite),['Docs:docs']);
    const kept = await docs('team_mission_review',{action:'keep',message:(await review(docs)).message,reason:'Fine'});
    assert.deepEqual(kept.asked,answered ? [] : ['Parser']);
    if (!answered) await parser('team_mission_review',{action:'keep',message:(await review(parser)).message,reason:'Fine'});
    assert.match(await html('HQ'),/回答 2 \/ 2 · <b>すべて回答済み/);
  }
});

it('asks a role that the round left out when a merge moves waiting roles below it',async t=>{
  const {chief,docs,parser,register,post,html,review,sqlite} = await team(t);
  await chief('team_mission_review',{action:'ask',role:'HQ'});
  await docs('team_mission_review',{action:'keep',message:(await review(docs)).message,reason:'Fine'});
  const later = await register('later');
  const {id} = await chief('team_role_define',{role:'Later',parent:'HQ',purpose:'New',mission:'Lead Later'});
  assert.equal((await post({job:String(id),decision:'approve'})).status,303);
  await later('team_role_join',{role:'Later'});
  await chief('team_reorganize',{source:'Build',destination:'Later',action:'merge',reason:'New team'});
  assert.deepEqual(openCopies(sqlite),['Later:later']);
  assert.match(await html('HQ'),/回答 1 \/ 3/);
  await later('team_mission_review',{action:'keep',message:(await review(later)).message,reason:'Fine'});
  await parser('team_mission_review',{action:'keep',message:(await review(parser)).message,reason:'Fine'});
  assert.match(await html('HQ'),/回答 3 \/ 3/);
});

it('moves an open request to whoever has to answer it now',async t=>{
  const {chief,build,register,review,html,sqlite} = await team(t);
  const next = await register('next');
  await next('team_role_join',{role:'Build'});
  await chief('team_mission_review',{action:'ask',role:'HQ'});
  const {message} = await review(build);
  await build('inbox');
  await build('request_update',{message,state:'started',expected:Date.now()+60000});
  const reader = () => openCopies(sqlite).find(r=>r.startsWith('Build:'));

  await chief('team_leader_set',{role:'Build',member:'next'});
  assert.equal(reader(),'Build:next');
  assert.equal((await build('pd_run')).requests.length,0,'the former leader has nothing to close');
  assert.deepEqual((await next('inbox')).messages.filter((m: any)=>m.kind==='request').map((m: any)=>m.id),[message]);
  assert.match(await html('Build'),/next の回答待ち/);

  await chief('team_leader_set',{role:'Build',member:'build'});
  assert.equal(reader(),'Build:build','a copy that came back is open again');
  await chief('team_relief',{action:'pause',member:'build',reason:'Out of usage'});
  assert.equal(reader(),'Build:chief');
  await chief('team_leader_set',{role:'Build',member:'next'});
  await chief('team_reorganize',{source:'Build',destination:'Docs',action:'transfer',member:'build',reason:'Help there'});
  await chief('team_reorganize',{source:'Build',destination:'Docs',action:'transfer',member:'next',reason:'Help there'});
  assert.equal(reader(),'Build:chief','nobody is left in the role');
  await next('team_role_join',{role:'Build'});
  assert.equal(reader(),'Build:next');
  await chief('team_retire',{member:'next',reason:'Done',pending:'decline'});
  assert.equal(reader(),'Build:chief');
  await chief('team_mission_review',{action:'keep',message,reason:'Fine'});
  assert.equal(reader(),undefined);
});

it('hands an open request and an open draft to a successor',async t=>{
  const {chief,build,register,review,sqlite} = await team(t);
  const next = await register('next');
  await chief('team_mission_review',{action:'ask',role:'HQ'});
  const {message} = await review(build);
  await build('team_relief',{action:'offer',member:'build',role:'Build',successor:'next',reason:'Out of usage'});
  await next('team_relief',{action:'accept',relieve:'build',role:'Build'});
  assert.ok(openCopies(sqlite).includes('Build:next'));
  const draft = await next('team_mission_review',{action:'propose',message,mission:'Smaller',reason:'Try'});
  assert.equal(draft.sent_to,'chief');
  const top = await register('top');
  await top('team_role_join',{role:'HQ'});
  assert.equal((await top('pd_run')).requests.length,0);
});

it('registers the mission that the owner approved in a conversation of the top role',async t=>{
  const {chief,build,register,post,html,review,sqlite} = await team(t);
  const aide = await register('aide');
  const at = Date.now()-60000;
  const text = 'Ship <safely>\n- Small parts first';
  const approved = {role:'HQ',mission:text,previous:'Lead HQ',owner_words:'Yes, register "Ship <safely>".',approved_at:at};
  const mission = () => sqlite.prepare("SELECT mission,purpose FROM board_roles WHERE role='HQ'").get() as any;

  assert.match(await aide('team_role_update',approved,true),/joined the top role/,'no role');
  assert.match(await build('team_role_update',approved,true),/joined the top role/,'another role');
  await aide('team_role_join',{role:'HQ'});
  for (const change of [{owner_words:undefined},{approved_at:undefined},{mission:undefined},{purpose:'Wider'},{reason:'Why'},
    {approved_at:Date.now()+3600000},{owner_words:' '}]) assert.match(await aide('team_role_update',{...approved,...change},true),/approved_at|owner_words/);
  assert.match(await chief('team_role_update',{role:'HQ',mission:text},true),/owner_words/,'the leader has no way around the owner');
  for (const previous of ['Older text',undefined]) assert.match(await aide('team_role_update',{...approved,previous},true),/no longer the text in previous/);
  assert.match(await chief('team_role_update',{...approved,role:'Build',previous:'Lead Build'},true),/joined the top role/,'the way is for the top role alone');
  assert.deepEqual({...mission()},{mission:'Lead HQ',purpose:'HQ'});
  assert.equal(sqlite.prepare("SELECT count(*) AS n FROM room_messages WHERE topic GLOB 'mission-review:*'").get()!.n,0);

  // The member that talks with the owner registers it, and need not lead the role.
  const saved = await aide('team_role_update',approved);
  assert.deepEqual([saved.before,saved.changed,saved.asked.sort()],['Lead HQ',true,['Build','Docs']]);
  assert.deepEqual({...mission()},{mission:text,purpose:'HQ'});
  assert.ok(await review(build));
  assert.match((await chief('inbox')).messages[0].body,/aide.*オーナーの承認/);
  assert.equal((await aide('inbox')).messages.length,0);
  const again = await aide('team_role_update',approved);
  assert.deepEqual([again.changed,again.asked],[false,[]],'a retry writes nothing');

  const page = await html('HQ');
  assert.match(page,/変更あり<\/b> · aide が登録[^]*オーナーの承認「Yes, register &quot;Ship &lt;safely&gt;&quot;\.」/);
  const former = /name="previous" value="([^"]*)"><input type="hidden" name="rootMission" value="([^"]*)"><button>元のミッションに戻す/.exec(page)!;
  assert.deepEqual(former.slice(1),['Ship &lt;safely&gt;\n- Small parts first','Lead HQ']);
  assert.equal((await post({role:'HQ',previous:text,rootMission:'Lead HQ'})).status,303);
  assert.equal(mission().mission,'Lead HQ');
  assert.match(await html('HQ'),/変更あり<\/b> · オーナー · /);
  assert.doesNotMatch(await html('Build'),/rootMission/);
});

// Names an issue that the session does not hold, which is refused while a request waits.
const nextWork = async (call: (name: string, args: Record<string,unknown>) => Promise<any>) => {
  const {issue} = await call('create',{session_id:undefined,tool:'test',prefix:'tt',request_id:randomUUID(),body:'Work'});
  return {task:issue.id+': start'};
};

it('takes a declined review or draft as no change, for a leader without the review tool',async t=>{
  const {chief,build,docs,parser,review,html,sqlite} = await team(t);
  const work = await nextWork(chief);
  const asked = await chief('team_mission_review',{action:'ask',role:'HQ'});
  assert.equal(asked.asked.length,2);
  const {message} = await review(build);
  assert.match((await build('inbox')).messages[0].body,/request_update の declined/);
  assert.match(await build('check',work,true),/requests_waiting/);
  sqlite.prepare(`INSERT INTO room_messages(project,room,reply_to,kind,send_key,writer,body,sent_at,urgency)
    SELECT project,'#help',?,'notice','a-reply',id,'Yes',1,'break' FROM agent_tags WHERE name='build'`).run(message);
  assert.match(await build('check',work,true),/requests_waiting/,'a reply asks nobody below');

  // One request that cannot change leaves the review open too.
  const foreign = (await review(docs)).message;
  assert.match(await build('request_update',{messages:[message,foreign],state:'declined'},true),/request_conflict/);
  assert.equal((await review(build)).message,message);
  assert.equal(await review(parser),undefined);

  const {message:plain} = await chief('send',{room:'general',kind:'request',mentions:['build'],body:'Look'});
  await build('inbox');
  const declined = await build('request_update',{messages:[plain,message],state:'declined'});
  assert.deepEqual([declined.state,declined.missions_kept],['declined',['Build']]);
  await build('request_update',{message,state:'declined'},true);
  assert.ok(await review(parser),'the answer asks the next level');
  assert.match(await html('HQ'),/回答 1 \/ 3/);
  await build('check',work);

  await docs('team_mission_review',{action:'propose',message:foreign,mission:'Write less',reason:'Shorter'});
  const [draft] = (await chief('inbox')).messages.filter((m: any)=>m.kind==='request');
  assert.match(await chief('check',work,true),/requests_waiting/);
  assert.deepEqual((await chief('request_update',{message:draft.id,state:'declined'})).missions_kept,['Docs']);
  await chief('check',work);
  assert.match(await html('HQ'),/回答 2 \/ 3/);
  assert.equal((await chief('request_update',{message:draft.id,state:'declined'},true)).includes('request_conflict'),true);
  assert.equal(sqlite.prepare("SELECT count(*) AS n FROM room_messages WHERE send_key GLOB 'mission-answer:*'").get()!.n,2);
});

it('does not hold up a leader whose new session may not answer',async t=>{
  const {chief,build,docs,register,parser,review} = await team(t);
  const work = await nextWork(chief);
  await chief('team_mission_review',{action:'ask',role:'HQ'});
  const {message} = await review(build);
  const again = await register('build');
  await again('inbox');
  await again('check',work);
  await again('check',{task:'Nothing'});
  assert.match(await again('team_mission_review',{action:'keep',message,reason:'Fine'},true),/declined/);
  const closed = await again('request_update',{message,state:'declined'});
  assert.deepEqual(closed.missions_kept,[]);
  assert.equal((await again('pd_run')).requests.length,0);
  assert.equal(await review(parser),undefined,'nobody answered');
  assert.deepEqual((await chief('pd_run')).mission_reviews_below.map((r: any)=>[r.role,r.message]).filter((r: any)=>r[0]==='Build'),[['Build',message]]);
  await docs('team_mission_review',{action:'keep',message:(await review(docs)).message,reason:'Fine'});
  assert.equal((await again('pd_run')).requests.length,0,'an answer elsewhere does not bring it back');
  assert.deepEqual((await chief('team_mission_review',{action:'keep',message,reason:'For Build'})).asked,['Parser']);
});

it('lets a former leader go on when no leader above works',async t=>{
  const {chief,build,register,parser,review,sqlite} = await team(t);
  const work = await nextWork(chief);
  await chief('team_mission_review',{action:'ask',role:'HQ'});
  const {message} = await review(build);
  await build('inbox');
  sqlite.exec("UPDATE agent_tags SET status=char(10)||'休止中：使用量を待つ' WHERE name='chief'");
  sqlite.exec("DELETE FROM board_members WHERE role='Build'");
  assert.ok(openCopies(sqlite).includes('Build:build'));
  await build('check',work);
  assert.deepEqual((await build('request_update',{message,state:'declined'})).missions_kept,[]);
  assert.equal(await review(parser),undefined);
  const next = await register('next');
  await next('team_role_join',{role:'Build'});
  assert.equal((await review(next)).message,message,'whoever takes the role over is asked');
  assert.ok(openCopies(sqlite).includes('Build:next'));
});
