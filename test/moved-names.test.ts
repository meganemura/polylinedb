// Exercises moved project names and renamed issue keys on a real local store; test/moved-names-d1.integration.ts runs the same flow on workerd D1.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initializeStore, openStore } from '../src/local-store/index.ts';
import { executeOperation, parseOperation } from '../src/records/index.ts';
import { runMovedNamesFlow } from './fixtures/moved-names-flow.ts';

test('a renamed project name and every old issue key lead to the current name and key, and a snapshot carries both', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'pd-moved-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, 'store'); initializeStore({ directory: path });
  const opened = openStore({ directory: path }); t.after(() => opened.close());
  await runMovedNamesFlow(opened.db);

  const snapshot = opened.exportSnapshot();
  assert.deepEqual(snapshot.project_moves.map(move => [move.project, move.moved_to]), [['kettle', 'owner/kettle'], ['owner/kettles', 'owner/kettle']]);
  assert.ok(snapshot.issue_keys.some(key => key.key === 'teapot-3' && key.issue_id === 'kettle-2' && key.current));
  const copy = join(directory, 'copy'); initializeStore({ directory: copy });
  const restored = openStore({ directory: copy }); t.after(() => restored.close());
  assert.equal(restored.importSnapshot(snapshot).result, 'imported');
  const shown = await executeOperation(restored.db, parseOperation({ op: 'show', id: 'kettle-2' }), 'alice') as { issue: { id: string } };
  assert.equal(shown.issue.id, 'teapot-3', 'the restored store follows the old key');
  const listed = await executeOperation(restored.db, parseOperation({ op: 'list', project: 'kettle' }), 'alice') as { issues: { id: string }[] };
  assert.deepEqual(listed.issues.map(issue => issue.id), ['teapot-1', 'teapot-2', 'teapot-2.1', 'teapot-2.2', 'teapot-3', 'teapot-4', 'teapot-5', 'kettle-4'].sort((a, b) => a.localeCompare(b, 'en', { numeric: true })));
});
