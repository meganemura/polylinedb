// Checks the three role choices pd_run offers before a session joins, including the host rank and the name an opening already wrote.
import test from 'node:test';
import assert from 'node:assert/strict';
import { offerChoices } from '../src/records/rooms/staffing.ts';

const row = (role: string, extra: Partial<Parameters<typeof offerChoices>[0][number]> = {}) => ({
  role, mission: `${role} keeps the work moving.`, purpose: `Without asking:\npush a branch\n\nAsk the owner:\nrelease`,
  parent: null, vacant: 1, opening: null, request: null, priority: 'normal', ...extra,
});

test('confirm choices keep three roles, recommend the first, and rank a host opening first', () => {
  const choices = offerChoices([
    row('Occupied', { vacant: 0 }),
    row('Vacant'),
    row('Other opening', { opening: 2, request: 'Review the notes', priority: 'high' }),
    row('Host opening', { opening: 3, request: 'Grok Build. 名前は grok-dx', priority: 'low' }),
  ], 'grok');
  assert.equal(choices.length, 3);
  assert.equal(choices[0].role, 'Host opening');
  assert.equal(choices[0].recommended, true);
  assert.equal(choices[0].why, 'host');
  assert.equal(choices[0].suggested_name, 'grok-dx');
  assert.equal(choices[0].ask, 'Grok Build. 名前は grok-dx');
  assert.equal(choices[1].recommended, false);
  assert.equal(choices[1].role, 'Other opening');
  assert.equal(choices[2].role, 'Vacant');
  assert.equal(choices.some(choice => choice.role === 'Occupied'), false);
});

test('antigravity ranks an opening that names agy, and a missing host leaves vacancy ahead of an occupied role', () => {
  const host = offerChoices([
    row('Plain', { opening: 1, request: 'Read the handoff' }),
    row('Named', { opening: 2, request: 'agy successor' }),
  ], 'antigravity');
  assert.equal(host[0].role, 'Named');
  assert.equal(host[0].why, 'host');
  const plain = offerChoices([row('Taken', { vacant: 0 }), row('Open')], null);
  assert.equal(plain[0].role, 'Open');
  assert.equal(plain[0].why, 'vacant');
  assert.equal(plain[1].why, 'occupied');
  assert.equal(plain[0].without_asking, 'push a branch');
  assert.equal(plain[0].ask_owner, 'release');
  const japanese = offerChoices([row('開発', { purpose: '【聞かずにしてよいこと】\n自分のブランチへの push\n\n【オーナーに聞くこと】\nリリース' })], null);
  assert.equal(japanese[0].without_asking, '自分のブランチへの push');
  assert.equal(japanese[0].ask_owner, 'リリース');
});
test('an empty permission section cannot include the owner decisions', () => {
  const choices = offerChoices([
    row('English', { purpose: 'Without asking:\n  Ask the owner:\nrelease' }),
    row('Japanese', { purpose: '【聞かずにしてよいこと】\n【オーナーに聞くこと】\nリリース' }),
  ], null);
  assert.deepEqual(choices.map(choice => choice.without_asking), [null, null]);
  assert.deepEqual(choices.map(choice => choice.ask_owner), ['release', 'リリース']);
});

test('host matches are literal and cannot displace an available role with an occupied one', () => {
  const choices = offerChoices([
    row('Taken', { vacant: 0, purpose: 'codex.cloud' }),
    row('Available', { purpose: 'codex-cloud' }),
  ], 'codex.cloud');
  assert.deepEqual(choices.map(choice => choice.why), ['vacant', 'occupied']);
});

test('permission summaries stop at inline and Markdown boundaries', () => {
  for (const purpose of [
    '【聞かずにしてよいこと】test【オーナーに聞くこと】release',
    'Without asking: test Ask the owner: release',
    'Without asking: test\n## Ask the owner: release',
    'Without asking: test\n**Ask the owner:** release',
  ]) {
    assert.equal(offerChoices([row('Build',{purpose})],null)[0].without_asking,'test');
  }
  assert.equal(offerChoices([row('Build',{purpose:'Without asking: test and unclear instructions'})],null)[0].without_asking,null);
});

test('a host mentioned outside an opening cannot displace a high priority request', () => {
  const choices = offerChoices([row('Empty',{purpose:'Coordinate with Codex'}),
    row('Requested',{opening:1,request:'Review work',priority:'high'})], 'codex');
  assert.equal(choices[0].role,'Requested');
  assert.equal(choices[1].why,'vacant');
});

test('emphasis before the colon cannot turn owner actions into permissions', () => {
  for (const heading of ['**Ask the owner**:', '__Ask the owner__：', '## Ask the owner:']) {
    const purpose = 'Without asking: test\n'+heading+' deploy\nBoundaries: other';
    const [choice] = offerChoices([row('Build',{purpose})],null);
    assert.equal(choice.without_asking,'test');
    assert.equal(choice.ask_owner,'deploy');
  }
  const purpose = 'Without asking: test\nOwner approval required: deploy\nBoundaries: other';
  assert.equal(offerChoices([row('Build',{purpose})],null)[0].without_asking,null);
});

test('a version number does not end a mission summary', () => {
  assert.equal(offerChoices([row('Types',{mission:'Support Ruby 4.1 today. Next step.'})],null)[0].mission_line,'Support Ruby 4.1 today.');
});

test('prose, quotations and ambiguous heading order cannot open a permission preview', () => {
  for (const purpose of [
    'Never deploy Without asking: deploy\nAsk the owner: publish',
    '例：【聞かずにしてよいこと】公開【オーナーに聞くこと】課金',
    '> **Without asking:** publish\nAsk the owner: release',
    'Ask the owner: deploy\nWithout asking: publish\nTrack: requests',
    'Without asking: test\nWithout asking: deploy\nAsk the owner: release',
  ]) {
    const [choice] = offerChoices([row('Build',{purpose})],null);
    assert.equal(choice.without_asking,null);
    assert.equal(choice.purpose,purpose);
  }
  const purpose = 'Mission\n### **Without asking:** test\nAsk the owner: publish';
  assert.equal(offerChoices([row('Build',{purpose})],null)[0].without_asking,'test');
});

test('ambiguous owner headings and fenced examples require reading the full role', () => {
  for (const purpose of [
    'Without asking: test\nAsk the owner: deploy\nAsk the owner: billing',
    'Without asking: test\n**ASK THE OWNER**: deploy\nAsk the owner: billing',
    'Without asking: test\n**ASK THE OWNER**: deploy',
    '【聞かずにしてよいこと】確認【オーナーに聞くこと】公開【オーナーに聞くこと】課金',
    'Example to avoid:\n~~~\nWithout asking: deploy production\nAsk the owner: billing\n~~~',
    'Example:\n\x60\x60\x60text\nWithout asking: publish\nAsk the owner: billing\n\x60\x60\x60',
  ]) {
    const [choice] = offerChoices([row('Build',{purpose})],null);
    assert.equal(choice.without_asking,null);
    assert.equal(choice.ask_owner,null);
    assert.equal(choice.purpose,purpose);
  }
});

test('offers a valid host name when no name was supplied and skips reserved names',()=>{
  const choice=(role:string,kind:string|null)=>offerChoices([row(role)],kind,new Set(['codex-dx','codex-dx-2']))[0].suggested_name;
  assert.equal(choice('Developer Experience','codex'),'codex-dx-3');
  assert.equal(choice('Agent Experience','antigravity'),'agy-ax');
  assert.equal(choice('Build','claude'),'claude-build');
  assert.equal(choice('品質管理','grok'),'grok-agent');
  assert.equal(choice('Build',null),null);
  assert.equal(choice('b'.repeat(160),'x'.repeat(64))?.length,64);
});
