// `pd ui` serves the /ui pages from a local store: a real CLI process, a real SQLite file, and real HTTP requests.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { request as httpRequest } from 'node:http';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, type TestContext } from 'node:test';

const executable = fileURLToPath(new URL('../src/cli.ts', import.meta.url));

function environment(cwd: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, XDG_CONFIG_HOME: join(cwd, '..', 'config-home') };
  for (const name of ['POLYLINEDB_ACTOR', 'POLYLINEDB_ACTOR_KIND', 'POLYLINEDB_DATA_DIR', 'POLYLINEDB_CONNECTION', 'POLYLINEDB_SESSION_ID']) delete env[name];
  return env;
}

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'polylinedb-local-ui-'));
  const cwd = join(root, 'work');
  const directory = join(root, 'store');
  mkdirSync(cwd);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const run = (args: string[]) => {
    const result = spawnSync(process.execPath, [executable, '--data-dir', directory, '--actor', 'local:person', ...args], { cwd, env: environment(cwd), encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  return { cwd, directory, run };
}

async function startUi(t: TestContext, cwd: string, directory: string): Promise<{ url: URL; stop(): Promise<number | null> }> {
  const child = spawn(process.execPath, [executable, 'ui', '--port', '0', '--data-dir', directory, '--actor', 'local:person'], { cwd, env: environment(cwd) });
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr += chunk; });
  const exited = new Promise<number | null>(resolve => child.on('close', resolve));
  t.after(() => { if (child.exitCode === null) child.kill('SIGKILL'); });
  const line = await new Promise<string>((resolve, reject) => {
    let stdout = '';
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      stdout += chunk;
      const end = stdout.indexOf('\n');
      if (end !== -1) resolve(stdout.slice(0, end));
    });
    child.on('close', status => reject(new Error(`pd ui exited with ${status}: ${stderr}`)));
  });
  const printed = JSON.parse(line) as { mode: string; url: string; actor: string };
  assert.equal(printed.mode, 'local');
  assert.equal(printed.actor, 'local:person');
  return { url: new URL(printed.url), stop: () => { child.kill('SIGTERM'); return exited; } };
}

// fetch cannot set Host, so the rebinding check goes through node:http.
function rawGet(url: URL, host: string): Promise<number | undefined> {
  return new Promise((resolve, reject) => {
    httpRequest({ host: url.hostname, port: url.port, path: url.pathname, headers: { host } }, response => { response.resume(); resolve(response.statusCode); }).on('error', reject).end();
  });
}

test('pd ui serves the /ui pages and writes as the local actor', async t => {
  const { cwd, directory, run } = fixture(t);
  run(['init']);
  const created = run(['create', '--tool', 'demo', '--project', 'web', '--body', 'Read me in the local UI']);
  const id: string = created.issue.id;
  const ui = await startUi(t, cwd, directory);
  const origin = ui.url.origin;

  for (const path of ['/ui', '/ui/agents', '/ui/team', '/ui/stuck', '/ui/landing', '/ui/activity', '/ui/projects', '/ui/new', '/ui/posts', '/ui/p/demo/web', '/ui/search?q=local']) {
    const response = await fetch(origin + path);
    assert.equal(response.status, 200, path);
    assert.match(response.headers.get('content-security-policy') ?? '', /default-src 'none'/, path);
    assert.ok(!(await response.text()).includes('href="/ui/board"'), path);
  }
  const page = await fetch(`${origin}/ui/i/${id}`);
  assert.match(await page.text(), /Read me in the local UI/);
  // The Worker's Dispatch button needs its webhook; the local pages never draw it.
  assert.doesNotMatch(await (await fetch(`${origin}/ui/i/${id}`)).text(), /\/dispatch"/);

  const root = await fetch(origin + '/', { redirect: 'manual' });
  assert.equal(root.status, 302);
  assert.equal(root.headers.get('location'), '/ui');
  assert.equal((await fetch(origin + '/ui/inbox', { redirect: 'manual' })).headers.get('location'), '/ui');
  assert.equal((await fetch(origin + '/ui/nothing')).status, 404);
  assert.equal((await fetch(origin + '/mcp', { method: 'POST' })).status, 404);

  assert.equal(await rawGet(ui.url, 'attacker.example'), 421);
  assert.equal(await rawGet(ui.url, `localhost:${ui.url.port}`), 200);

  const form = { 'content-type': 'application/x-www-form-urlencoded' };
  const crossSite = await fetch(`${origin}/ui/i/${id}/comment`, { method: 'POST', headers: { ...form, origin: 'http://attacker.example' }, body: 'body=forged', redirect: 'manual' });
  assert.equal(crossSite.status, 403);
  const posted = await fetch(`${origin}/ui/i/${id}/comment`, { method: 'POST', headers: { ...form, origin }, body: 'body=Written+from+the+local+UI', redirect: 'manual' });
  assert.equal(posted.status, 303);

  const shown = run(['show', id]);
  assert.deepEqual(shown.comments.map((comment: { body: string; created_by: string }) => [comment.body, comment.created_by]), [['Written from the local UI', 'local:person']]);

  assert.equal(await ui.stop(), 0);
});

test('pd ui refuses a store that was never initialized', t => {
  const { cwd, directory } = fixture(t);
  const result = spawnSync(process.execPath, [executable, 'ui', '--port', '0', '--data-dir', directory, '--actor', 'local:person'], { cwd, env: environment(cwd), encoding: 'utf8' });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /uninitialized_store/);
});
