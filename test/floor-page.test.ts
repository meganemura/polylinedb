/** Verifies what the Issues page says about each department: how many boxes stand where, who is at the bench, and where each link leads. */
import { it } from 'node:test';
import assert from 'node:assert/strict';
import type { Box } from '../src/records/index.ts';
import { floorPage } from '../src/service/ui/floor.ts';

const now = Date.parse('2027-01-01T08:00:00Z');
const box = (id: string, more: Partial<Box> = {}): Box => ({id,text:`# Title of ${id}\nbody`,priority:2,stage:'waiting',department:'Build',holder:null,stopped:null,closed:null,...more});
const agent = (name: string, task: string) => ({name,task,last_check:Date.now(),standby:null,blocker:null});
const board = {roles:['HQ','Build','Quiet'].map(role => ({role})),members:[{name:'maker',role:'Build'},{name:'helper',role:'Build'}],
  agents:[agent('maker','Write'),agent('helper','')],looks:new Map()} as never;
const viewer = {now:now/1000,role:'human',dispatch:'hidden',labels:new Map(),actor:'a',boardAvailable:true,roomsAvailable:true,owner:[]};
const page = (boxes: Box[], department?: string, owner: unknown[] = []) => {
  const html = floorPage({boxes,board,project:'team/app',department,releases:false},{...viewer,owner} as never,{today:0,stuck:0});
  return html.slice(html.indexOf('<main'));
};
const laneOf = (html: string, name: string) => html.split(`<section class="lane" aria-label="${name}">`)[1]!.split('</section>')[0]!;

it('counts every box though a pile stops growing, and links each drawn one by its title',()=>{
  const many = Array.from({length:30},(_,at) => box(`app-${at+1}`));
  const build = laneOf(page(many),'Build');
  assert.match(build,/aria-label="未着手 30件"/);
  assert.equal(build.split('<span class="heap">')[1]!.split('</div>')[0]!.match(/href="\/ui\/i\//g)!.length,24);
  assert.match(build,/title="未着手&#10;Title of app-1" aria-label="app-1 Title of app-1、未着手"/);
  assert.match(build,/href="\/ui\/projects\/team%2Fapp\?department=Build#waiting"/);
  const all = page(many,'Build');
  assert.equal(all.split('id="waiting"')[1]!.split('</section>')[0]!.match(/<li>/g)!.length,30);
});

it('puts held boxes on the bench before stopped ones, and says for how long those stand still',()=>{
  const day = 86_400_000;
  const build = laneOf(page([box('app-1',{stage:'bench',stopped:now-15*day}),box('app-2',{stage:'bench',holder:'maker'}),box('app-3',{stage:'done',closed:now})]),'Build');
  assert.ok(build.indexOf('app-2 Title')<build.indexOf('app-1 Title'));
  assert.match(build,/app-1 Title of app-1、15日停止/); assert.match(build,/title="作業中・maker&#10;/);
  assert.match(build,/class="walk"><a[^>]*aria-label="maker、作業中"/);
  assert.match(build.split('class="beside"')[1]!,/aria-label="helper、/);
  assert.match(build,/aria-label="リリース待ち リリースの時刻がまだありません"/,'an unknown release time is not a zero');
});

it('names the departments without work, and keeps issues without a department in sight',()=>{
  const html = page([box('app-1'),box('app-2',{department:null})]);
  assert.match(html,/仕事がない部署<\/b><a[^>]*>HQ<\/a><a[^>]*>Quiet<\/a>/);
  assert.match(laneOf(html,'部署未設定'),/app-2 Title/);
  assert.match(page([box('app-2',{department:null})],'未設定'),/<b>Title of app-2<\/b>/);
  assert.match(page([]),/チケットはまだありません/);
});

it('puts what waits for the owner on top, escaped, and only then',()=>{
  assert.doesNotMatch(page([box('app-1')]),/class="for-owner"/);
  const html = page([box('app-1',{text:'<b>x</b>'})],undefined,[{href:'/ui/i/app-1#decide',source:'app-1',text:'Choose <one>',context:'',action:'判断する'}]);
  assert.ok(html.indexOf('class="for-owner"')<html.indexOf('class="floor"'));
  assert.match(html,/Choose &lt;one&gt;[\s\S]*href="\/ui\/i\/app-1#decide">判断する/);
  assert.match(html,/&lt;b&gt;x&lt;\/b&gt;/);
});
