// Exercises project listing and rename on a real local store; test/projects-d1.integration.ts runs the same flow on workerd D1.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initializeStore, openStore } from '../src/local-store/index.ts';
import { runProjectsFlow } from './fixtures/projects-flow.ts';

test('projects lists each project with its counts, and project_rename moves every issue and memory in one write', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'pd-projects-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, 'store'); initializeStore({ directory: path });
  const opened = openStore({ directory: path }); t.after(() => opened.close());
  await runProjectsFlow(opened.db);
});

test('pd projects and pd project rename FROM TO run the same operations from the CLI', t => {
  const root = mkdtempSync(join(tmpdir(), 'pd-projects-cli-')); t.after(() => rmSync(root, { recursive: true, force: true }));
  const cwd = join(root, 'work'); mkdirSync(cwd);
  const source = fileURLToPath(new URL('../src/cli.ts', import.meta.url));
  const env: NodeJS.ProcessEnv = { ...process.env, XDG_CONFIG_HOME: join(root, 'config') };
  delete env.POLYLINEDB_CONNECTION; delete env.POLYLINEDB_DATA_DIR; delete env.POLYLINEDB_ACTOR; delete env.POLYLINEDB_ACTOR_KIND;
  const run = (args: string[], status = 0) => {
    const result = spawnSync(process.execPath, [source, '--data-dir', join(root, 'store'), '--actor', 'test:cli', ...args], { cwd, env, encoding: 'utf8' });
    assert.equal(result.status, status, result.stderr);
    return JSON.parse(status === 0 ? result.stdout : result.stderr);
  };
  run(['init']);
  run(['create', '--tool', 'teahouse', '--project', 'teahouse', '--body', 'Brew']);
  run(['memory', 'create', '--project', 'teahouse', '--title', 'Leaves', '--body', 'Green.']);
  assert.deepEqual(run(['projects']), { projects: [{ project: 'teahouse', issues: 1, memories: 1 }], moves: [] });
  assert.deepEqual(run(['project', 'rename', 'teahouse', 'owner/teahouse']), { renamed: { from: 'teahouse', to: 'owner/teahouse', issues: 1, memories: 1 } });
  assert.deepEqual(run(['projects']), { projects: [{ project: 'owner/teahouse', issues: 1, memories: 1 }], moves: [{ project: 'teahouse', moved_to: 'owner/teahouse' }] });
  assert.equal(run(['project', 'rename', 'teahouse'], 2).error.code, 'invalid_input');
  assert.deepEqual(run(['project', 'rename', 'owner/teahouse', 'owner/teahouse', '--prefix', 'tea']),
    { renamed: { from: 'owner/teahouse', to: 'owner/teahouse', issues: 0, memories: 0, keys: [{ from: 'pd-1', to: 'tea-1' }] } });
  const shown = run(['show', 'pd-1']);
  assert.deepEqual([shown.issue.id, shown.key_moved], ['tea-1', [{ from: 'pd-1', to: 'tea-1' }]], 'the old key leads to the issue and says where it moved');
  assert.equal(run(['show', 'tea-1']).issue.id, 'tea-1');
});
