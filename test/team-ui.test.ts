// Renders /ui/team and one role page from an invented team, so the board's order, states and links are pinned.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initializeStore, openStore } from '../src/local-store/index.ts';
import { uiResponse, uiTarget } from '../src/service/ui/index.ts';
import type { UiCaller } from '../src/service/ui/index.ts';
import { writeTeamFixture } from './fixtures/roles-flow.ts';

const caller: UiCaller = { actor: { id: 'access:owner', kind: 'human' }, role: 'human', dispatch: 'hidden' };
const labels = new Map([['service:lead', 'Lead agent']]);

function store(t: test.TestContext) {
  const directory = mkdtempSync(join(tmpdir(), 'pd-team-ui-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const location = { directory: join(directory, 'store') };
  initializeStore(location);
  const opened = openStore(location);
  t.after(() => opened.close());
  return opened;
}

async function page(db: Parameters<typeof uiResponse>[0], path: string): Promise<string> {
  const url = new URL(`https://issues.example${path}`);
  const target = uiTarget(url, 'GET');
  assert.ok(target !== null && target.kind === 'ui', `${path}: ${JSON.stringify(target)}`);
  const response = await uiResponse(db, labels, target.route, caller, url, null);
  const html = await response.text();
  assert.equal(response.status, 200, html.slice(0, 300));
  return html;
}

/** The rows in the order the page writes them, each as its state and slug. */
function rows(html: string): [string, string][] {
  return [...html.matchAll(/<span class="chip[^"]*">(Unheld|Stopped|Errored|Quiet|Waiting|Idle|Working)<\/span><span class="mono">([a-z0-9-]+)<\/span>/g)]
    .map(match => [match[1] ?? '', match[2] ?? '']);
}

test('the team board shows one row per role, worst state first, with the holder and what it waits on', async t => {
  const { db } = store(t);
  await writeTeamFixture(db);
  const html = await page(db, '/ui/team');
  assert.match(html, /<a[^>]* href="\/ui\/team" aria-current="page" aria-label="Team">/);
  assert.match(html, /<title>Team · pd<\/title>/);
  assert.deepEqual(rows(html), [['Unheld', 'research-2'], ['Quiet', 'research-1'], ['Waiting', 'integrator'], ['Working', 'lead']]);
  assert.ok(html.includes('1 unheld, 1 quiet, and 1 waiting.'), html.slice(html.indexOf('<h1>'), html.indexOf('<h1>') + 300));
  assert.ok(html.includes('waits on research-2'), 'the waiting row says who it waits on');
  assert.ok(html.includes('waiting for the second patch'));
  assert.ok(html.includes('reading the board'));
  assert.ok(html.includes('claude-integrator') && html.includes('codex-1'));
  assert.ok(html.includes('reports to lead'));
  for (const slug of ['lead', 'research-1', 'research-2', 'integrator']) {
    assert.ok(html.includes(`href="/ui/role/kettle/${slug}"`), slug);
  }
  // research-2 holds one issue and nobody holds the role, so a count shows beside an empty holder.
  const unheld = html.slice(html.indexOf('>research-2<'));
  assert.ok(unheld.includes('<b>1</b>open'), 'the unheld role still counts its issues');
  assert.ok(unheld.includes('Nobody holds it'));

  // One project chosen shows the same rows, and the select remembers it.
  const chosen = await page(db, '/ui/team?project=kettle');
  assert.deepEqual(rows(chosen), rows(html));
  assert.ok(chosen.includes('<option value="kettle" selected>kettle</option>'));
});

test('a role page shows the charter, the holder, the history and the issues the label owns', async t => {
  const { db } = store(t);
  await writeTeamFixture(db);
  const html = await page(db, '/ui/role/kettle/research-2');
  assert.match(html, /<title>research-2 · Team · pd<\/title>/);
  assert.ok(html.includes('Runs the second experiment'));
  assert.ok(html.includes('Nobody holds this role.'));
  assert.ok(html.includes('Nobody has held this role yet.'));
  assert.ok(html.includes('Second experiment'), 'the issue under the role is listed');
  assert.ok(html.includes('href="/ui/team?project=kettle"'));
  assert.ok(html.includes('href="/ui/role/kettle/lead"'), 'reports_to links to the role it reports to');

  const lead = await page(db, '/ui/role/kettle/lead');
  assert.ok(lead.includes('Keeps the plan, decides, and reports to nobody'));
  assert.ok(lead.includes('claude-lead') && lead.includes('reading the board'));
  assert.ok(lead.includes('<span class="chip c l-agents">Open</span>'));
  assert.ok(lead.includes('No open issue carries the label role:lead.'));
});

test('a board with no roles says so, and an unknown role is not found', async t => {
  const { db } = store(t);
  const empty = await page(db, '/ui/team');
  assert.ok(empty.includes('No project holds a role yet.'));
  const url = new URL('https://issues.example/ui/role/kettle/absent');
  const target = uiTarget(url, 'GET');
  assert.ok(target !== null && target.kind === 'ui');
  assert.equal((await uiResponse(db, labels, target.route, caller, url, null)).status, 404);
  assert.deepEqual(uiTarget(new URL('https://issues.example/ui/role/kettle'), 'GET'), { kind: 'missing' });
  assert.deepEqual(uiTarget(new URL('https://issues.example/ui/role/kettle/Bad'), 'GET'), { kind: 'missing' });
  assert.deepEqual(uiTarget(new URL('https://issues.example/ui/team?project=%00'), 'GET'), { kind: 'not_found_page' });
  assert.deepEqual(uiTarget(new URL('https://issues.example/ui/role/a/b/lead'), 'GET'), { kind: 'ui', route: { page: 'role', project: 'a/b', slug: 'lead' } });
});
