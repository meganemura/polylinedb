// Runs moved project names and renamed issue keys on one store; local SQLite and workerd D1 run the same flow.
import assert from 'node:assert/strict';
import { executeOperation, parseOperation } from '../../src/records/index.ts';
import { PolylinedbError } from '../../src/records/store/errors.ts';
import type { SqlExecutor } from '../../src/records/persistence/persistence.ts';

type Row = Record<string, unknown>;

export async function runMovedNamesFlow(db: SqlExecutor): Promise<void> {
  const run = async (value: unknown, actor = 'alice'): Promise<Row> => await executeOperation(db, parseOperation(value), actor) as Row;
  const refusal = async (pending: Promise<unknown>) => {
    try { await pending; } catch (error) { return error; }
    return assert.fail('The call was accepted');
  };
  const create = async (project: string, prefix: string, extra: Row = {}) =>
    ((await run({ op: 'create', prefix, request_id: crypto.randomUUID(), tool: 'test', project, body: 'Brew', ...extra })).issue as Row).id as string;
  const ids = (rows: unknown) => (rows as Row[]).map(row => row.id);

  // A project renamed without a prefix keeps its keys, and its old name leads to the new one.
  const epic = await create('kettle', 'kettle', { type: 'epic' });
  const task = await create('kettle', 'kettle');
  const child = await create('kettle', 'kettle', { parent: epic });
  const existing = await create('owner/kettle', 'teapot');
  assert.deepEqual([epic, task, child, existing], ['kettle-1', 'kettle-2', 'kettle-1.1', 'teapot-1']);
  await run({ op: 'dependency_add', dependent_id: task, blocker_id: epic, expected_revision: 1, request_id: crypto.randomUUID() });
  const memory = ((await run({ op: 'memory_create', project: 'kettle', prefix: 'kettle', request_id: crypto.randomUUID(), title: 'Water', body: 'Soft.' })).memory as Row).id;

  assert.deepEqual(await run({ op: 'project_rename', from: 'kettle', to: 'owner/kettle' }, 'bob'),
    { renamed: { from: 'kettle', to: 'owner/kettle', issues: 3, memories: 1 } });
  assert.deepEqual(await run({ op: 'projects' }), { projects: [{ project: 'owner/kettle', issues: 4, memories: 1 }], moves: [{ project: 'kettle', moved_to: 'owner/kettle' }] });
  const listed = await run({ op: 'list', project: 'kettle' });
  assert.deepEqual(ids(listed.issues), ['kettle-1', 'kettle-1.1', 'kettle-2', 'teapot-1'], 'a list of the old name lists the new project');
  assert.deepEqual(listed.project_moved, { from: 'kettle', to: 'owner/kettle' });
  const remembered = await run({ op: 'memory_show', project: 'kettle', id: memory });
  assert.equal((remembered.memory as Row).project, 'owner/kettle', 'a memory read through the old name finds the memory');
  assert.equal(((await run({ op: 'create', prefix: 'kettle', request_id: crypto.randomUUID(), tool: 'test', project: 'kettle', body: 'Pour' })).issue as Row).project, 'owner/kettle', 'a create under the old name files in the new project');
  assert.deepEqual((await run({ op: 'projects' })).moves, [{ project: 'kettle', moved_to: 'owner/kettle' }], 'the old name grows no project');

  // A second rename keeps one hop for every old name, and a rename back makes the old name a project again.
  await run({ op: 'project_rename', from: 'owner/kettle', to: 'owner/kettles' });
  assert.deepEqual((await run({ op: 'projects' })).moves, [{ project: 'kettle', moved_to: 'owner/kettles' }, { project: 'owner/kettle', moved_to: 'owner/kettles' }]);
  await run({ op: 'project_rename', from: 'owner/kettles', to: 'owner/kettle' });
  assert.deepEqual((await run({ op: 'projects' })).moves, [{ project: 'kettle', moved_to: 'owner/kettle' }, { project: 'owner/kettles', moved_to: 'owner/kettle' }]);
  assert.deepEqual(await run({ op: 'project_rename', from: 'kettle', to: 'owner/kettle' }), { renamed: { from: 'owner/kettle', to: 'owner/kettle', issues: 0, memories: 0 }, project_moved: { from: 'kettle', to: 'owner/kettle' } }, 'a repeat moves nothing');

  // A prefix gives each issue with another prefix the next number of that prefix; a child stays under its parent.
  const renamed = await run({ op: 'project_rename', from: 'owner/kettle', to: 'owner/kettle', prefix: 'teapot' });
  assert.deepEqual((renamed.renamed as Row).keys, [
    { from: 'kettle-1', to: 'teapot-2' }, { from: 'kettle-1.1', to: 'teapot-2.1' }, { from: 'kettle-2', to: 'teapot-3' }, { from: 'kettle-3', to: 'teapot-4' }]);
  assert.deepEqual(ids((await run({ op: 'list', project: 'owner/kettle' })).issues), ['teapot-1', 'teapot-2', 'teapot-2.1', 'teapot-3', 'teapot-4'], 'lists run in key order');

  // An old key still reaches the issue, under its current key, and says that it moved.
  const shown = await run({ op: 'show', id: 'kettle-2' });
  assert.equal((shown.issue as Row).id, 'teapot-3');
  assert.deepEqual(shown.key_moved, [{ from: 'kettle-2', to: 'teapot-3' }]);
  assert.equal((await run({ op: 'show', id: 'teapot-3' })).key_moved, undefined, 'a current key needs no note');
  const blockers = (await run({ op: 'dependency_list', dependent_id: 'kettle-2' })).blockers as Row[];
  assert.deepEqual(blockers.map(blocker => blocker.id), ['teapot-2']);

  // A new child of a renamed parent gets its key under the parent's current key.
  const later = await create('owner/kettle', 'teapot', { parent: 'teapot-2' });
  assert.equal(later, 'teapot-2.2');
  assert.equal(((await run({ op: 'show', id: 'kettle-1.2' })).issue as Row).id, 'teapot-2.2', 'its id is one of its keys');
  assert.equal(await create('owner/kettle', 'teapot'), 'teapot-5', 'the counter moved past every new key');
  assert.equal(await create('kettle', 'kettle'), 'kettle-4', 'the old prefix never gives a key twice');

  // A refusal names the current key.
  const closed = await refusal(run({ op: 'claim_show', issue_id: 'kettle-9' }));
  assert.ok(closed instanceof PolylinedbError && closed.code === 'not_found');
  const conflict = await refusal(run({ op: 'update', id: 'kettle-2', changes: [{ field: 'body', value: 'Steep', expected: 99 }] }));
  assert.ok(conflict instanceof PolylinedbError && conflict.code === 'conflict');
  assert.match(JSON.stringify(conflict.details), /teapot-3/);

  // Prose keeps what was written.
  await run({ op: 'comment', id: 'teapot-3', body: 'kettle-2' });
  const comments = (await run({ op: 'show', id: 'teapot-3' })).comments as Row[];
  assert.equal(comments.at(-1)?.body, 'kettle-2');
}
