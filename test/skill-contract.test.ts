import { runGuide } from '../src/records/rooms/run-guide.ts';
// Pins the operations and arguments that the bundled skill names to the advertised MCP schemas and annotations.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mcpAnnotationsFor, operationSchemas } from '../src/records/index.ts';

const entry = readFileSync(new URL('../skills/polylinedb/SKILL.md', import.meta.url), 'utf8');
const skill = entry + '\n' + readFileSync(new URL('../skills/polylinedb/REFERENCE.md', import.meta.url), 'utf8');
test('the entry keeps specialist procedures available on demand', () => {
  assert.ok(entry.includes('[REFERENCE.md](REFERENCE.md)'));
  assert.ok(entry.length < skill.length / 2);
});
const uses = {
  actor: [], memory_context: ['project'], memory_show: [], dependency_worklist: ['state', 'project'], show: ['id'], list: ['label'],
  claim_show: ['issue_id'], claim_acquire: ['issue_id', 'incarnation', 'session_id', 'request_id', 'ttl'],
  claim_renew: ['claim_proof', 'expected_revision'], claim_report: ['claim_proof', 'kind', 'text'], claim_release: ['claim_proof', 'expected_revision'], claim_handoff: ['claim_proof', 'expected_revision', 'request_id', 'tip', 'summary'],
  update: ['claim_proof'], close: ['claim_proof'], comment: ['id', 'body', 'handle', 'via', 'reply_to'], comment_edit: ['id', 'comment_id', 'body', 'expected'], dependency_add: [], dependency_remove: [],
  team_context: ['project', 'role'], team_start: ['target', 'session_id', 'request_id'], team_update: ['note', 'next_step', 'blocker', 'evidence', 'ack_seq'],
  team_ask: ['to_role', 'work_id', 'body'], team_handoff: ['to_role', 'next_step'], team_done: ['target', 'outcome', 'reason', 'result'],
  star: ['id', 'comment_id', 'handle'], unstar: [], posts: ['project', 'handle', 'min_stars'],
  item_add: ['id', 'kind', 'text', 'options', 'recommended', 'request_id'], item_resolve: ['id', 'n', 'to', 'note'], wait: ['since', 'issue_ids', 'kinds'],
} as const;

test('every operation the skill names is an advertised MCP tool with the arguments the skill uses', () => {
  const schemas: Record<string, { properties: Record<string, unknown> }> = operationSchemas;
  for (const [name, args] of Object.entries(uses)) {
    assert.ok(skill.includes(`\`${name}\``), `the skill names ${name}`);
    const schema = schemas[name];
    assert.ok(schema, `${name} has a schema`);
    assert.equal(mcpAnnotationsFor(name).openWorldHint, false, `${name} has MCP annotations`);
    for (const arg of args) assert.ok(arg in schema.properties, `${name} accepts ${arg}`);
  }
  assert.deepEqual((operationSchemas.dependency_worklist.properties.state as { enum: string[] }).enum, ['ready', 'blocked']);
});

test('the skill identifies the pd connection before stopping for a missing tool', () => {
  const rules = [
    'Do not substitute another tool.',
    'Before stopping because a named tool is missing, see which connection each visible pd tool comes from.',
    'The name prefix or the namespace names that connection.',
    'Check for more than one pd connection, such as a host connector import and a configured MCP server.',
    'For example, a Codex session can show a connector import beside a configured MCP server.',
    'Use one connection that advertises the tools needed for this task.',
    'If none does, stop and report the missing names, the source of the visible tools, and that a connector import can keep the tool list from its creation time (refresh it) or that a configured server may need its own login.',
  ];
  for (const sentence of rules) assert.ok(skill.includes(sentence), sentence);
});

// A shipped skill outlives the release it was written for, so release status in its text goes stale.
test('the skill takes capabilities from advertised schemas rather than release status', () => {
  assert.doesNotMatch(skill, /\b\d+\.\d+\.\d+\b/, 'the skill names no package version');
  assert.doesNotMatch(skill, /\bschema \d/i, 'the skill names no schema number');
  assert.doesNotMatch(skill, /\bunreleased\b|\bpre-release\b|\bnot yet (released|published)\b/i, 'the skill has no release status');
});

test('the repository keeps its landing rules and pd issue ids out of the changelogs and commit messages', async () => {
  const workflow = readFileSync(new URL('../docs/agent-workflow.md', import.meta.url), 'utf8');
  assert.ok(workflow.includes('Neither changelog names pd issue ids'));
  assert.ok(workflow.includes('never name a pd issue id'));
  assert.ok(workflow.includes('Never push a release tag or run `npm publish` by hand.'));
  assert.ok(workflow.includes('Nobody adds a landing-record commit.'));
  assert.match(workflow, /project agent decides whether to merge to main/);
  assert.match(workflow, /successful Check on the exact candidate/);
  const run = (await runGuide("start","codex")).body!;
  assert.match(run, /project agent decides whether to merge to main/);
  assert.doesNotMatch(run + skill + workflow, /kitchen:ticket|origin\/queue/);
  assert.doesNotMatch(workflow, /landing changelog commit|one commit on top of the commits being landed/);
  assert.ok(readFileSync(new URL('../CLAUDE.md', import.meta.url), 'utf8').includes('[docs/releasing.md](docs/releasing.md)'));
});

test('the skill tells a new holder about an expired lease and a stalled holder to hand off', () => {
  assert.ok(skill.includes('It also returns `previous_lease`: the lease that expired without a release just before this acquisition, or `null`.'));
  assert.ok(skill.includes('read the issue comments and look for a pushed `work/<issue id>` branch'));
  assert.ok(skill.includes('Push `work/<issue id>`, write a `comment` that says what is done and what remains, set status `open` with the proof, and release the claim.'));
});

test('the skill says that in_progress needs the claim proof and that a plain handoff reopens the issue first', () => {
  assert.ok(skill.includes('`in_progress` requires the proof, for every actor, unless the issue is an epic. Without it, `update` fails with `claim_required`.'));
  assert.ok(skill.includes('For a handoff without `claim_handoff`, record the current pointers, set status `open` with the proof, and then release the issue claim.'));
});

test('the skill asks for one post per finished issue, under the claim, and a star when a lesson helped', () => {
  assert.ok(skill.includes("A post needs no issue and no claim: `post` with the `project` writes it to that project's timeline."));
  assert.ok(skill.includes('Never put a secret, a credential, a private path, or text from a private source into a post. When there is no lesson, post nothing.'));
  assert.ok(skill.includes('When a post helped you, `star` it with your handle.'));
  assert.ok(skill.includes('Pass `handle` and `via` only on a lesson, never on a status, verification, or handoff comment'));
});

// Claude Code sessions and Codex work on the same issues at once and see each other only through claims and status.
test('the skill gives a short start, continue, and finish procedure that keeps the claim and status visible', () => {
  assert.ok(skill.includes('## Start, continue, and finish an issue'));
  assert.ok(skill.includes('Make one session UUID when the session starts'));
  assert.ok(skill.includes('`incarnation` (the `claim.store_incarnation` from `show`)'));
  assert.ok(skill.includes('If the state is `active` and `lease.session_id` is not yours, another agent holds the issue. Do not work on it.'));
  assert.ok(skill.includes('`update` the status to `in_progress` with the status version from `show` and the proof.'));
  assert.ok(skill.includes('Never leave an issue `in_progress` without a claim, and never work on an issue without one.'));
});
