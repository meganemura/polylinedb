/** Verifies the board buttons that start a Claude: one press is sent once, taken by one session, and ends as a handover or a membership. */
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
const project = 'test/launch';
const board = 'https://pd.example/ui/board?project='+encodeURIComponent(project);
const address = 'https://api.anthropic.com/v1/claude_code/routines/trig_1/fire';
const token = 'launch-secret-token';
const session = 'https://claude.ai/code/session_1';

// HQ is led by chief, and codex-build leads Build with one ticket in hand.
async function fixture(t: TestContext,{settings = {},table = true,actors = '["access:alice"]'}: {settings?: Record<string,string>; table?: boolean; actors?: string} = {}) {
  const made = makeWorkerEnv(actors), {sqlite} = made;
  const env = {...made.env,POLYLINEDB_LAUNCH_URL:address,POLYLINEDB_LAUNCH_TOKEN:token,LAUNCH_PROJECT:project,...settings};
  t.after(()=>sqlite.close());
  for (const file of [...migrations,...(table ? ['board-launches'] : [])]) sqlite.exec(readFileSync(new URL(`../migrations/${file}.sql`,import.meta.url),'utf8'));
  const sent: {url: string; init: RequestInit}[] = [];
  const answers: (() => Response | Promise<Response>)[] = [];
  t.mock.method(globalThis,'fetch',async (url: string,init: RequestInit)=>{
    sent.push({url,init});
    return (answers.shift() ?? (()=>Response.json({claude_code_session_id:'session_1',claude_code_session_url:session})))();
  });
  const jwt = await makeJwt('alice');
  const caller = () => {
    const session_id = randomUUID();
    return async (name: string, args: Record<string,unknown> = {}, refused = false) => {
      const response = await handleRequest(new Request('https://pd.example/mcp',{
        method:'POST',headers:{'content-type':'application/json',accept:'application/json, text/event-stream',
          'mcp-protocol-version':'2025-11-25','cf-access-jwt-assertion':jwt},
        body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:{project,session_id,...args}}}),
      }),env,authenticate);
      const json = await response.json() as any;
      assert.equal(json.result?.isError,refused,JSON.stringify(json));
      return refused ? JSON.stringify(json.result) : json.result.structuredContent;
    };
  };
  const register = async (agent: string,kind: string) => {
    const call = caller();
    await call('agent_register',{agent,kind,room:'general'});
    return call;
  };
  const post = (body: Record<string,string>,origin = 'https://pd.example') => handleRequest(new Request(board,{
    method:'POST',headers:{origin,'cf-access-jwt-assertion':jwt},body:new URLSearchParams(body)}),env,authenticate);
  const page = async (query: string) => {
    const response = await handleRequest(new Request(board+query,{headers:{'cf-access-jwt-assertion':jwt}}),env,authenticate);
    const html = await response.text();
    assert.equal(response.status,200,html);
    assert.doesNotMatch(html,new RegExp(token));
    return html.slice(html.indexOf('<main'));
  };
  const chief = await register('chief','claude'), build = await register('codex-build','codex');
  for (const [name,parent,member] of [['HQ',undefined,chief],['Build','HQ',build]] as const) {
    const {id} = await chief('team_role_define',{role:name,purpose:name,mission:'Lead '+name,...(parent ? {parent} : {})});
    if (actors === '["access:alice"]') assert.equal((await post({job:String(id),decision:'approve'})).status,303);
    else return {post,page,sent,sqlite,chief,build,caller,register,answers,env};
    await member('team_role_join',{role:name});
  }
  await build('check',{task:'Write the parser'});
  return {post,page,sent,sqlite,chief,build,caller,register,answers,env};
}
const press = {launch:'takeover',member:'codex-build',role:'Build'};
const states = (sqlite: DatabaseSync) => sqlite.prepare('SELECT state FROM board_launches ORDER BY id').all().map(row=>row.state);

it('hands the work of a Codex agent to one Claude after one confirmation',async t=>{
  const {post,page,sent,sqlite,build,caller} = await fixture(t);
  const before = await page('&dept=Build');
  assert.match(before,/Hand over to Claude[\s\S]*リーダーも引き継ぎます。[\s\S]*Write the parser[\s\S]*直近15分以内に活動しています/);
  assert.doesNotMatch(await page('&dept=HQ'),/Hand over to Claude/,'a Claude needs no handover');

  const pressed = await post(press);
  assert.equal(pressed.status,303);
  assert.match(pressed.headers.get('location')!,/&dept=Build#launches$/);
  await post(press);
  assert.equal(sent.length,1,'a second press sends nothing');
  assert.equal(sent[0].url,address);
  assert.equal(sent[0].init.body,'{}');
  assert.equal(new Headers(sent[0].init.headers).get('authorization'),'Bearer '+token);
  assert.equal(new Headers(sent[0].init.headers).get('anthropic-version'),'2023-06-01');
  const waiting = await page('&dept=Build');
  assert.match(waiting,/起動をリクエストしました/);
  assert.match(waiting,new RegExp(session));
  assert.doesNotMatch(waiting,/引き継ぎを始める/);
  // Nothing moves before the successor is there.
  await build('check',{task:'Still here'});

  assert.equal((await build('team_launch',{action:'take'})).launch,null,'a registered agent cannot take the press');
  const next = caller(), late = caller();
  const work = await next('team_launch',{action:'take'});
  assert.deepEqual([work.operation,work.role,work.member,work.register_as,work.job],['takeover','Build','codex-build','claude-build',null]);
  assert.deepEqual(await next('team_launch',{action:'take'}),work,'a repeated call returns the same press');
  assert.equal((await late('team_launch',{action:'take'})).launch,null);
  await late('team_launch',{action:'join',launch:work.launch},true);
  await late('team_launch',{action:'fail',launch:work.launch,reason:'Not mine'},true);
  assert.match(await next('team_launch',{action:'join',launch:work.launch},true),/agent_register: agent claude-build/);
  await next('agent_register',{agent:work.register_as,kind:'claude',room:'general'});
  assert.equal((await next('team_launch',{action:'join',launch:work.launch})).state,'joined');
  assert.equal((await next('team_launch',{action:'join',launch:work.launch})).state,'joined','a lost answer may be asked again');

  const role = (await next('team_board',{full:true})).roles.find((r: any)=>r.role==='Build');
  assert.equal(role.leader,'claude-build');
  assert.match(JSON.stringify(sqlite.prepare('SELECT reason FROM agent_reliefs').all()),/オーナーが Board で/);
  assert.match(await page('&dept=Build'),/Claude が参加しました（claude-build）[\s\S]*休止中 · codex-build/);
  // The session has done its one press.
  assert.equal((await next('team_launch',{action:'take'})).launch,null);
});

it('approves and fills an opening with a Claude',async t=>{
  const {post,page,sent,chief,caller,sqlite} = await fixture(t);
  const {id} = await chief('team_role_define',{role:'Build',purpose:'One more',kind:'opening',term:'long'});
  assert.match(await page('&records=1'),/承認して Claude で始める/);
  assert.match((await post({launch:'opening',job:String(id)})).headers.get('location')!,new RegExp(`records=1#job-${id}$`));
  await post({launch:'opening',job:String(id)});
  assert.equal(sent.length,1);
  assert.match(await page('&records=1'),/募集中[\s\S]*起動をリクエストしました/);
  const next = caller(), work = await next('team_launch',{action:'take'});
  assert.deepEqual([work.operation,work.job,work.member,work.register_as],['opening',id,null,'claude-build']);
  await next('agent_register',{agent:work.register_as,kind:'claude',room:'general'});
  await next('team_launch',{action:'join',launch:work.launch});
  assert.equal(sqlite.prepare('SELECT state FROM staffing_jobs WHERE id=?').get(id)!.state,'filled');
  const before = sent.length;
  await post({launch:'opening',job:String(id)}).catch(()=>{});
  assert.equal(sent.length,before,'a filled opening starts nobody');
});

it('pauses the former member even when the Claude joined the role by hand first',async t=>{
  const {post,page,caller} = await fixture(t);
  await post(press);
  const next = caller(), work = await next('team_launch',{action:'take'});
  await next('agent_register',{agent:work.register_as,kind:'claude',room:'general'});
  await next('team_role_join',{role:'Build'});
  await next('team_launch',{action:'join',launch:work.launch});
  const role = (await next('team_board',{full:true})).roles.find((r: any)=>r.role==='Build');
  assert.equal(role.leader,'claude-build');
  assert.match(await page('&dept=Build'),/休止中 · codex-build/);
});

it('lets one of two sessions into an opening',async t=>{
  const {post,chief,caller,register,sqlite} = await fixture(t);
  const {id} = await chief('team_role_define',{role:'Build',purpose:'One more',kind:'opening',term:'long'});
  await post({launch:'opening',job:String(id)});
  const next = caller(), other = await register('helper','codex'), work = await next('team_launch',{action:'take'});
  await next('agent_register',{agent:work.register_as,kind:'claude',room:'general'});
  const ended = await Promise.allSettled([next('team_launch',{action:'join',launch:work.launch}),other('team_role_join',{role:'Build'})]);
  const members = sqlite.prepare("SELECT count(*) AS total FROM board_members WHERE role='Build' AND agent IN (SELECT id FROM agent_tags WHERE name='claude-build')").get()!.total;
  assert.equal(members,ended[0].status==='fulfilled' ? 1 : 0);
  if (ended[0].status==='rejected') assert.match(String(ended[0].reason),/no longer open/);
  assert.equal(sqlite.prepare('SELECT state FROM staffing_jobs WHERE id=?').get(id)!.state,'filled');
});

it('ends a refused send, keeps an unknown one, and lets an old press go',async t=>{
  const {post,page,sent,answers,caller,sqlite} = await fixture(t);
  answers.push(()=>new Response(null,{status:429,headers:{'retry-after':'600'}}));
  await post(press);
  assert.match(await page('&dept=Build'),/引き継ぎを始める[\s\S]*上限に達しました\(429\)。10分後/);
  assert.equal((await caller()('team_launch',{action:'take'})).launch,null,'a refused press waits for nobody');

  answers.push(()=>{ throw new Error('timeout'); });
  await post(press);
  const unknown = await page('&dept=Build');
  assert.match(unknown,/送信結果を確認できません[\s\S]*1分経過しても/);
  assert.doesNotMatch(unknown,/>再送信</);
  const id = String(sqlite.prepare("SELECT id FROM board_launches WHERE state='waiting'").get()!.id);
  const again = () => post({launch:'again',id,role:'Build'});
  const minute = () => sqlite.exec('UPDATE board_launches SET pressed_at=pressed_at-61000,taken_at=taken_at-61000');
  await again();
  assert.equal(sent.length,2,'no repeat in the first minute');
  minute();
  assert.match(await page('&dept=Build'),/再送信/);
  await Promise.all([again(),again(),again()]);
  await again();
  assert.equal(sent.length,3);
  assert.deepEqual(states(sqlite),['unsent','waiting']);

  answers.push(()=>new Response(null,{status:429,headers:{'retry-after':'600'}}));
  minute();
  await again();
  assert.deepEqual(states(sqlite),['unsent','waiting'],'a refused repeat leaves the first send its session');
  assert.match(await page('&dept=Build'),/再送信できませんでした。[^<]*429[\s\S]*1分経過しても/);

  // A Worker that stopped in the middle of a send leaves the press open, and a repeat goes out later.
  sqlite.exec("UPDATE board_launches SET state='sending' WHERE state='waiting'");
  minute();
  await again();
  assert.equal(sent.length,5);

  const first = caller();
  await first('team_launch',{action:'take'});
  minute();
  await again();
  assert.equal(sent.length,5,'a taken press is not sent again');
  await first('team_launch',{action:'fail',launch:Number(id),reason:'No access <b>'});
  assert.match(await page('&dept=Build'),/失敗 · No access &lt;b&gt;/);

  await post(press);
  sqlite.exec('UPDATE board_launches SET pressed_at=pressed_at-3700000 WHERE id=(SELECT max(id) FROM board_launches)');
  assert.equal((await caller()('team_launch',{action:'take'})).launch,null);
  assert.match(await page('&dept=Build'),/1時間経過しても/);
  await post(press);
  assert.deepEqual(states(sqlite),['unsent','failed','failed','waiting']);
});

it('sends nothing without the address, the table, the right project or the owner',async t=>{
  const broken: {settings?: Record<string,string>; table?: boolean}[] = [{settings:{POLYLINEDB_LAUNCH_URL:''}},{settings:{POLYLINEDB_LAUNCH_TOKEN:' '}},{settings:{LAUNCH_PROJECT:'other'}},{table:false},
    {settings:{POLYLINEDB_LAUNCH_URL:'https://api.anthropic.com.example/v1/claude_code/routines/trig_1/fire'}}];
  for (const options of broken) {
    const {post,page,sent,build} = await fixture(t,options);
    assert.match(await page('&dept=Build'),/Claude の起動は未設定です/);
    assert.equal((await post(press)).status,303);
    assert.equal(sent.length,0);
    assert.equal((await build('team_launch',{action:'take'})).launch,null);
  }
  const {post,sent} = await fixture(t);
  assert.equal((await post(press,'https://elsewhere.example')).status,403);
  const agent = await fixture(t,{actors:'[{"actor":"access:alice","role":"agent"}]'});
  assert.equal((await agent.post(press)).status,403);
  assert.equal(sent.length+agent.sent.length,0);
});

it('lets the owner add a department, open a place in it and start a Claude, from the board alone',async t=>{
  const {post,page,sent,chief,caller,sqlite} = await fixture(t);
  const count = (sql: string) => Number(sqlite.prepare(sql).get()!.n);
  const key = (html: string, add: string) => new RegExp(`name="add" value="${add}"><input type="hidden" name="key" value="([^"]+)"`).exec(html)![1]!;

  // Both ways in show while nothing is open.
  const organization = await page('');
  assert.doesNotMatch(organization,/メンバーを募集|hire-link/);
  assert.match(await page('&dept=Build'),/<details><summary>メンバーを募集/);
  assert.match(organization,/<summary>＋ 部署を追加<\/summary>/);
  assert.match(organization,/<option selected>HQ<\/option>/);
  const department = {add:'department',key:key(organization,'department'),role:'Support & care',parent:'Build',lead:'Readers get an answer.',
    details:'Within a day\r\n- Nothing is lost',purpose:''};
  const added = await post(department);
  assert.equal(added.status,303);
  assert.match(added.headers.get('location')!,/&dept=Support%20%26%20care#job-\d+$/);
  // The same form sent twice makes one department and leads to the same place.
  assert.equal((await post(department)).headers.get('location'),added.headers.get('location'));
  assert.equal(count("SELECT count(*) n FROM staffing_jobs WHERE role='Support & care'"),1);
  const made = (await chief('team_board',{full:true})).roles.find((r: any)=>r.role==='Support & care');
  assert.equal(made.parent,'Build');
  assert.equal(made.mission,'Readers get an answer.\n- Within a day\n- Nothing is lost');
  assert.match(made.purpose,/任せる範囲は書かれていません/);
  const own = await page('&dept=Support%20%26%20care');
  assert.match(own,/提案者 オーナー/);
  assert.match(own,/Claude で始める/);
  assert.doesNotMatch(own,/提案者 chief|name="add" value="opening"/);

  // An opening in a department that exists.
  const opening = {add:'opening',term:'long',key:key(await page('&dept=Build'),'opening'),role:'Build',work:'Answer <mail>',end:'No mail waits'};
  const places = await Promise.all([post(opening),post(opening)]);
  assert.equal(places[0]!.headers.get('location'),places[1]!.headers.get('location'));
  assert.equal(count("SELECT count(*) n FROM staffing_jobs WHERE role='Build' AND kind='opening' AND state='open'"),1);
  const id = /#job-(\d+)$/.exec(places[0]!.headers.get('location')!)![1]!;
  assert.match(await page('&dept=Build'),/【仕事の内容】\nAnswer &lt;mail&gt;\n\n【終わりの条件】\nNo mail waits/);
  assert.match(await page(''),/<b>Build<\/b>\s*<span class="badge">募集中<\/span>/);
  // A second form, opened earlier in another tab, is refused and keeps what was typed.
  const second = await post({...opening,key:randomUUID(),work:'Typed text'});
  assert.equal(second.status,409);
  assert.match(await second.text(),/この部署の枠がもう1つあります[\s\S]*Typed text/);

  assert.equal(sent.length,0,'nothing starts before the owner asks for a Claude');
  assert.match((await post({launch:'opening',job:id,role:'Build'})).headers.get('location')!,new RegExp(`dept=Build#job-${id}$`));
  assert.equal(sent.length,1);
  const next = caller(), work = await next('team_launch',{action:'take'});
  assert.deepEqual([work.operation,work.role,String(work.job)],['opening','Build',id]);
  await next('agent_register',{agent:work.register_as,kind:'claude',room:'general'});
  await next('team_launch',{action:'join',launch:work.launch});
  assert.equal(sqlite.prepare('SELECT state FROM staffing_jobs WHERE id=?').get(id)!.state,'filled');
});

it('refuses a department or an opening that does not fit, and says why',async t=>{
  const {post,page,chief,sqlite} = await fixture(t);
  const jobs = () => sqlite.prepare('SELECT count(*) n FROM staffing_jobs').get()!.n;
  const before = jobs();
  const department = {add:'department',role:'Support',parent:'HQ',lead:'Readers get an answer.',details:'',purpose:''};
  const refused = async (body: Record<string,string>, status: number, reason: RegExp) => {
    const response = await post({key:randomUUID(),...body}), html = await response.text();
    assert.equal(response.status,status,html);
    assert.match(html,reason);
    return html;
  };
  assert.match(await refused({...department,role:'build',lead:'Keep <this>'},409,/同じ名前の部署がもうあります/),/value="Keep &lt;this&gt;"/);
  await refused({...department,parent:'Nowhere'},409,/部署が変わりました/);
  await refused({...department,parent:''},409,/部署が変わりました/);
  await refused({...department,role:'a\nb'},400,/1行で/);
  await refused({...department,lead:' '},400,/短い一文/);
  await refused({...department,details:'x'.repeat(1000)},400,/1000文字/);
  await refused({...department,key:'again'},400,/開き直して/);
  await refused({add:'opening',term:'long',role:'Nowhere',work:'a',end:'b'},409,/部署が変わりました/);
  await refused({add:'opening',term:'long',role:'Build',work:'a',end:''},400,/完了条件/);
  assert.equal((await post({key:randomUUID(),...department},'https://elsewhere.example')).status,403);
  assert.equal(jobs(),before);

  // A proposal that waits is decided where the department is shown.
  const {id} = await chief('team_role_define',{role:'Build',purpose:'One more',kind:'opening',term:'long'});
  await refused({add:'opening',term:'long',role:'Build',work:'a',end:'b'},409,/枠がもう1つあります/);
  assert.match(await page(''),/<b>Build<\/b>\s*<span class="badge">承認待ち<\/span>/);
  assert.match((await post({job:String(id),role:'Build',decision:'approve'})).headers.get('location')!,/dept=Build#hire$/);
  await chief('team_role_define',{role:'Support',purpose:'Answers',parent:'HQ'});
  await refused(department,409,/提案が、もう承認を待っています/);

  // A name that differs only in case is the same department, before and after the approval.
  await refused({...department,role:'SUPPORT'},409,/提案が、もう承認を待っています/);
  await chief('team_role_define',{role:'support',purpose:'Answers',parent:'HQ'},true);
  sqlite.exec("INSERT INTO staffing_jobs(project,proposer,role,purpose,parent,priority,kind) SELECT project,proposer,'build',purpose,'HQ',priority,'role' FROM staffing_jobs WHERE role='Support'");
  const late = sqlite.prepare("SELECT id FROM staffing_jobs WHERE role='build'").get()!.id;
  assert.match(await (await post({job:String(late),decision:'approve'})).text(),/department Build already has this name/);
  assert.equal((await post({job:String(late),decision:'reject'})).status,303);

  // Many short details fit the field and still pass the limit once each has its mark.
  await refused({...department,role:'Docs',details:'x\n'.repeat(425)},400,/1000文字以内です。いま\d+文字なので、\d+文字減らして/);
});

it('takes back what nobody filled, and never loses a text that was sent again',async t=>{
  const {post,page,sqlite} = await fixture(t);
  const department = {add:'department',key:randomUUID(),role:'Support',parent:'HQ',lead:'Readers get an answer.',details:'',purpose:''};
  const job = (answer: Response) => /#job-(\d+)$/.exec(answer.headers.get('location')!)![1]!;
  const made = job(await post(department));
  // Going back, writing another name and pressing again is a new wish, and the next press creates it.
  const changed = await post({...department,role:'Docs',lead:'Typed again'}), html = await changed.text();
  assert.equal(changed.status,409);
  assert.match(html,/「Support」の追加がもう済んでいます[\s\S]*value="Typed again"/);
  const key = /name="key" value="([^"]+)"/.exec(html)![1]!;
  assert.notEqual(key,department.key);
  const child = job(await post({...department,key,role:'Docs',parent:'Support',lead:'Typed again'}));

  assert.match(await page('&dept=Support'),/Support は誰も参加していないため、部署も削除されます/);
  const held = await post({withdraw:made,role:'Support'});
  assert.equal(held.status,409);
  assert.match(await held.text(),/先に下の部署を取り消してください/);
  assert.doesNotMatch((await post({withdraw:child,role:'Docs'})).headers.get('location')!,/dept=/);
  // A request for a Claude that still runs holds the opening. One that expired does not.
  await post({launch:'opening',job:made,role:'Support'});
  assert.match(await (await post({withdraw:made,role:'Support'})).text(),/起動を頼んだあと/);
  sqlite.exec('UPDATE board_launches SET pressed_at=pressed_at-3600001');
  assert.equal((await post({withdraw:made,role:'Support'})).status,303);
  assert.deepEqual(sqlite.prepare("SELECT role FROM board_roles WHERE role IN ('Support','Docs')").all(),[]);
  assert.match(await (await post({withdraw:made})).text(),/もう開いていません/);
  // The first form, still open in another tab, no longer answers as if the department were there.
  const stale = await post(department);
  assert.equal(stale.status,409);
  assert.match(await stale.text(),/「Support」は、もう取り消されています/);

  // An opening goes alone, and a proposal that waits is refused the usual way.
  const opening = job(await post({add:'opening',term:'long',key:randomUUID(),role:'Build',work:'a',end:'b'}));
  assert.match((await post({withdraw:opening,role:'Build'})).headers.get('location')!,/dept=Build#hire$/);
  assert.match(await page('&dept=Build'),/name="add" value="opening"/);
  assert.equal(sqlite.prepare('SELECT state FROM staffing_jobs WHERE id=?').get(opening)!.state,'retired');

  const reader = await fixture(t);
  const open = job(await reader.post({...department,key:randomUUID()}));
  reader.env.ACCESS_ACTORS = '[{"actor":"access:alice","role":"reader"}]';
  assert.doesNotMatch(await reader.page('&dept=Support'),/取り消す/);
  assert.equal((await reader.post({withdraw:open})).status,403);
});

it('says that the first agent has to register before a department can be added',async t=>{
  const {post,sqlite} = await fixture(t);
  sqlite.exec("PRAGMA foreign_keys=OFF; DELETE FROM staffing_jobs; DELETE FROM board_members; DELETE FROM board_roles; DELETE FROM agent_tags");
  const refused = await post({add:'department',key:randomUUID(),role:'Lead',lead:'a',details:'',purpose:''});
  assert.equal(refused.status,409);
  assert.match(await refused.text(),/まだエージェントが1人も登録されていません/);
});

it('lets the owner add the first department, and shows a reader no form',async t=>{
  const {post,page,sqlite} = await fixture(t);
  sqlite.exec('PRAGMA foreign_keys=OFF; DELETE FROM staffing_jobs; DELETE FROM board_members; DELETE FROM board_roles');
  const html = await page('');
  assert.match(html,/＋ 部署を追加[\s\S]*部署はまだありません。/);
  assert.doesNotMatch(html,/<select name="parent">/);
  const made = await post({add:'department',key:randomUUID(),role:'Lead',lead:'The project reaches its goal.',details:'',purpose:'Decide the order.'});
  assert.equal(made.status,303);
  assert.equal(sqlite.prepare('SELECT parent FROM board_roles').get()!.parent,null);

  const reader = await fixture(t);
  reader.env.ACCESS_ACTORS = '[{"actor":"access:alice","role":"reader"}]';
  assert.doesNotMatch(await reader.page('')+await reader.page('&dept=Build'),/name="add"|メンバーを募集|部署を追加/);
  assert.equal((await reader.post({add:'department',key:randomUUID(),role:'Other',parent:'HQ',lead:'a',details:'',purpose:''})).status,403);
});

it('keeps a short assignment through resume and separates it from the next opening',async t=>{
  const {post,page,chief,caller,sqlite}=await fixture(t);
  const request={role:'Build',kind:'opening',purpose:'Review one change'};
  await chief('team_role_define',request,true);
  await chief('team_role_define',{...request,term:'short'},true);
  const {id}=await chief('team_role_define',{...request,term:'short',finish:'Record a verdict',priority:'low'});
  assert.equal((await post({job:String(id),decision:'approve'})).status,303);
  const long={add:'opening',role:'HQ',key:randomUUID(),work:'antigravity coordination',end:'Handover',term:'long'};
  assert.equal((await post(long)).status,303);
  assert.equal((await post({...long,term:'short'})).status,409);
  const board=await page('&records=1');
  assert.match(board,/増員 · 短期/);
  assert.match(board,/増員 · 長期/);
  const join=caller();
  const terms=(run:any)=>run.choices.map((c:any)=>c.term);
  assert.deepEqual(terms(await join('pd_run',{kind:'antigravity'})),['short','long']);
  assert.deepEqual(terms(await join('pd_run',{kind:'codex'})),['long','short']);
  await join('agent_register',{agent:'agy-one',kind:'antigravity',room:'general'});
  await join('team_role_join',{role:'Build'});
  assert.equal((await post({...long,key:randomUUID(),role:'Build'})).status,303);
  const resumed=await join('pd_run');
  assert.equal(resumed.roles[0].term,'short');
  assert.match(resumed.roles[0].assignment,/Review one change[\s\S]*Record a verdict/);
  await join('check',{task:'Reviewed one change'});
  await join('check',{finished:true,standby:'Verdict recorded'});
  await join('team_retire',{member:'agy-one',reason:'Verdict recorded'});
  assert.equal((await join('pd_run')).next,'team_return');
  sqlite.exec("UPDATE staffing_jobs SET term=NULL WHERE state='open' AND role='HQ'");
  assert.match(await page('&records=1'),/増員 · 未設定/);
  const legacy=(await caller()('pd_run',{role:'HQ'})).choices[0];
  assert.equal(legacy.term,null);
  const change={decision:'classify',job:legacy.opening,term:'short',finish:'One report'};
  await (await fixtureMember())('team_job_review',change,true);
  await chief('team_job_review',{...change,finish:undefined},true);
  const classified=await chief('team_job_review',change);
  assert.deepEqual([classified.term,classified.state],['short','open']);
  await chief('team_job_review',{...change,term:'long',finish:undefined},true);
  async function fixtureMember(){
    const member=caller();
    await member('agent_register',{agent:'peer',kind:'codex',room:'general'});
    return member;
  }
});

it('carries the short scope through a transfer and a merge without losing it to another membership',async t=>{
  const {post,chief,register}=await fixture(t);
  const approve=async (fields:Record<string,string>)=>{
    const {id}=await chief('team_role_define',fields);
    assert.equal((await post({job:String(id),decision:'approve'})).status,303);
  };
  await approve({role:'Review',parent:'HQ',purpose:'Review',mission:'Check changes'});
  await approve({role:'Build',kind:'opening',term:'short',purpose:'One change',finish:'Report outcome'});
  const peer=await register('agy-review','antigravity');
  await peer('team_role_join',{role:'Build'});
  const move={source:'Build',destination:'Review',reason:'Move review work'};
  await chief('team_reorganize',{...move,action:'transfer',member:'agy-review'});
  const scope=async (role:string)=>{
    const entry=(await peer('pd_run')).roles.find((r:{role:string})=>r.role===role);
    assert.equal(entry.term,'short');
    assert.match(entry.assignment,/One change[\s\S]*Report outcome/);
  };
  await scope('Review');
  await chief('team_reorganize',{...move,source:'Review',destination:'Build',action:'merge'});
  await scope('Build');
  await approve({role:'Other',parent:'HQ',purpose:'Other',mission:'Separate work'});
  await peer('team_role_join',{role:'Other'});
  await chief('team_reorganize',{...move,destination:'Other',action:'merge'},true);
  await scope('Build');
});

it('refuses to lose a short assignment to an existing membership at offer or acceptance',async t=>{
  const {post,chief,register,sqlite}=await fixture(t);
  const {id}=await chief('team_role_define',{role:'Build',kind:'opening',term:'short',purpose:'One review',finish:'Record outcome'});
  assert.equal((await post({job:String(id),decision:'approve'})).status,303);
  const former=await register('reviewer','codex'), next=await register('substitute','claude');
  await former('team_role_join',{role:'Build'});
  const offer={action:'offer',member:'reviewer',role:'Build',reason:'Quota',successor:'substitute'};
  const accept={action:'accept',role:'Build',relieve:'reviewer'};
  await former('team_relief',offer);
  const pending=(await next('pd_run')).relief_offers[0];
  assert.equal(pending.term,'short');
  assert.match(pending.assignment,/Record outcome/);
  await next('team_role_join',{role:'Build'});
  assert.equal((await next('pd_run')).relief_offers,undefined);
  assert.match(await next('team_relief',accept,true),/short assignment/);
  assert.match(await former('team_relief',offer,true),/short assignment/);
  assert.equal(sqlite.prepare('SELECT count(*) n FROM agent_retirements').get()!.n,0);
  assert.equal((await next('pd_run')).roles[0].assignment,null);
  const original=(await former('pd_run')).roles[0];
  assert.equal(original.term,'short');
  assert.match(original.assignment,/Record outcome/);
  const fresh=await register('fresh','claude');
  await former('team_relief',{...offer,successor:'fresh'});
  await fresh('team_relief',accept);
  assert.equal((await fresh('pd_run')).roles[0].assignment,original.assignment);
  assert.equal((await former('pd_run')).paused.successor,'fresh');
});
