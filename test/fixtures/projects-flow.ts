// Runs project listing and rename on one store; local SQLite and workerd D1 run the same flow.
import assert from 'node:assert/strict';
import { executeOperation, parseOperation } from '../../src/records/index.ts';
import { PolylinedbError } from '../../src/records/store/errors.ts';
import type { Actor } from '../../src/records/index.ts';
import type { SqlExecutor } from '../../src/records/persistence/persistence.ts';

type Row = Record<string, unknown>;
const agent: Actor = { id: 'service:scout', kind: 'agent' };

function helpers(db: SqlExecutor) {
  const run = async (value: unknown, actor: string | Actor = 'alice'): Promise<Row> => await executeOperation(db, parseOperation(value), actor) as Row;
  const sql = async (statement: string, ...params: (string | number | null)[]) => ((await db.batch([{ sql: statement, params }]))[0]?.rows ?? []).map(row => ({ ...row }));
  const refusal = async (pending: Promise<unknown>) => {
    try { await pending; } catch (error) { return error; }
    return assert.fail('The write was accepted');
  };
  const create = async (project: string, body: string) => ((await run({ op: 'create', prefix: 'pr', request_id: crypto.randomUUID(), tool: 'test', project, body })).issue as Row).id as string;
  const remember = async (project: string, title: string) => ((await run({ op: 'memory_create', prefix: 'pr', request_id: crypto.randomUUID(), project, title, body: `${title} body` })).memory as Row).id as string;
  const revision = async (project: string) => Number((await sql('SELECT revision FROM project_memory_revisions WHERE project = ?', project))[0]?.revision ?? 0);
  return { run, sql, refusal, create, remember, revision };
}

export async function runProjectsFlow(db: SqlExecutor): Promise<void> {
  const { run, sql, refusal, create, remember, revision } = helpers(db);
  assert.deepEqual(await run({ op: 'projects' }), { projects: [], moves: [] });

  const moved = [await create('teahouse', 'Brew'), await create('teahouse', 'Pour')];
  const kept = await create('owner/teahouse', 'Already moved');
  const other = await create('garden', 'Water');
  const movedMemory = await remember('teahouse', 'Leaves');
  const keptMemory = await remember('owner/teahouse', 'Cups');
  await remember('notes-only', 'Kettle');
  assert.deepEqual(await run({ op: 'projects' }), { projects: [
    { project: 'garden', issues: 1, memories: 0 }, { project: 'notes-only', issues: 0, memories: 1 },
    { project: 'owner/teahouse', issues: 1, memories: 1 }, { project: 'teahouse', issues: 2, memories: 1 }], moves: [] });

  const memoryBefore = (await run({ op: 'memory_show', project: 'teahouse', id: movedMemory })).memory as Row;
  const issueBefore = (await run({ op: 'show', id: moved[0] })).issue as Row & { versions: Row };
  const [fromRevision, toRevision] = [await revision('teahouse'), await revision('owner/teahouse')];
  const since = Number((await sql('SELECT COALESCE(MAX(seq), 0) AS seq FROM change_events'))[0]?.seq);

  const agentRefusal = await refusal(run({ op: 'project_rename', from: 'teahouse', to: 'owner/teahouse' }, agent));
  assert.ok(agentRefusal instanceof PolylinedbError && agentRefusal.code === 'agent_refused', 'an agent cannot rename a project');

  assert.deepEqual(await run({ op: 'project_rename', from: 'teahouse', to: 'owner/teahouse' }, 'bob'),
    { renamed: { from: 'teahouse', to: 'owner/teahouse', issues: 2, memories: 1 } });
  assert.deepEqual(await run({ op: 'projects' }), { projects: [
    { project: 'garden', issues: 1, memories: 0 }, { project: 'notes-only', issues: 0, memories: 1 },
    { project: 'owner/teahouse', issues: 3, memories: 2 }], moves: [{ project: 'teahouse', moved_to: 'owner/teahouse' }] },
    'the two projects merge, and the old name holds nothing and links to the new one');

  const issueAfter = (await run({ op: 'show', id: moved[0] })).issue as Row & { versions: Row };
  assert.equal(issueAfter.project, 'owner/teahouse');
  assert.equal(issueAfter.versions.project, Number(issueBefore.versions.project) + 1, 'the project field version moves like an update');
  assert.equal(issueAfter.updated_by, 'bob');
  assert.equal(((await run({ op: 'show', id: other })).issue as Row).project, 'garden', 'other projects stay');
  assert.equal(((await run({ op: 'show', id: kept })).issue as Row).project, 'owner/teahouse');

  const memoryAfter = (await run({ op: 'memory_show', project: 'owner/teahouse', id: movedMemory })).memory as Row;
  assert.deepEqual({ ...memoryAfter, updated_at: memoryBefore.updated_at }, { ...memoryBefore, project: 'owner/teahouse', updated_by: 'bob' }, 'the memory keeps its id, version, and text');
  assert.deepEqual(await run({ op: 'memory_show', project: 'teahouse', id: movedMemory }), { memory: memoryAfter, project_moved: { from: 'teahouse', to: 'owner/teahouse' } }, 'the old name reaches the memory and says where it moved');
  assert.deepEqual(((await run({ op: 'memory_list', project: 'owner/teahouse', limit: 10 })).memories as Row[]).map(memory => memory.id), [movedMemory, keptMemory].sort());
  assert.ok(await revision('teahouse') > fromRevision, 'an observer of the old project reads its memory as stale');
  assert.ok(await revision('owner/teahouse') > toRevision, 'an observer of the new project reads its memory as stale');

  const changes = ((await run({ op: 'changes', since: 0, limit: 100 })).changes as Row[]).filter(change => Number(change.seq) > since).map(({ issue_id, kind, fields, actor }) => ({ issue_id, kind, fields, actor }));
  assert.deepEqual(changes, moved.map(issue_id => ({ issue_id, kind: 'updated', fields: ['project'], actor: 'bob' })), 'each moved issue records one update of project');

  assert.deepEqual(await run({ op: 'project_rename', from: 'teahouse', to: 'owner/teahouse' }), { renamed: { from: 'owner/teahouse', to: 'owner/teahouse', issues: 0, memories: 0 }, project_moved: { from: 'teahouse', to: 'owner/teahouse' } }, 'a repeat moves nothing');
  const same = await refusal(run({ op: 'project_rename', from: 'garden', to: 'garden' }));
  assert.ok(same instanceof PolylinedbError && same.code === 'invalid_input');

  // All or nothing: an issue whose project version cannot grow fails the batch, and nothing moves.
  await sql('UPDATE issues SET project_v = 9007199254740991 WHERE id = ?', kept);
  await remember('owner/teahouse', 'Saucers');
  const before = await run({ op: 'projects' });
  assert.ok(await refusal(run({ op: 'project_rename', from: 'owner/teahouse', to: 'owner/tea' })));
  assert.deepEqual(await run({ op: 'projects' }), before, 'a failed rename writes nothing');

  // Interleave a rename after routing but immediately before the write batch.
  for (const kind of ['issue','child','memory','update','reverse']) {
    const project = 'source-'+kind, to = 'target-'+kind;
    const createInput = {op:'create',project,prefix:'late',tool:'test',body:'late',request_id:crypto.randomUUID()};
    const parent = kind === 'child' ? ((await run({...createInput,request_id:crypto.randomUUID(),type:'epic'})).issue as Row).id : undefined;
    const id = kind === 'update' ? await create('outside','move') : undefined;
    const input = kind === 'memory' ? {op:'memory_create',project,prefix:'late',request_id:crypto.randomUUID(),title:'late',body:'text'}
      : kind === 'update' ? {op:'update',id,changes:[{field:'project',expected:1,value:project},{field:'priority',expected:1,value:4}]}
      : parent ? {...createInput,parent} : createInput;
    let moved = false;
    const delayed: SqlExecutor = {...db,batch:async statements=>{
      if (!moved) {
        moved = true;
        await run({op:'project_rename',from:project,to});
      }
      const result = await db.batch(statements);
      if (kind === 'reverse') await run({op:'project_rename',from:to,to:project});
      return result;
    }};
    const error = await refusal(helpers(delayed).run(input));
    assert.ok(moved && error instanceof PolylinedbError && error.code === 'rename_conflict',kind+': '+String(error));
    assert.deepEqual(await sql('SELECT id FROM issues WHERE project=? UNION ALL SELECT id FROM memories WHERE project=?',project,project),[]);
    if (id) assert.deepEqual(await sql('SELECT project, priority_v FROM issues WHERE id=?',id),[{project:'outside',priority_v:1}]);
    const retry = await run(input);
    assert.equal(((retry.issue ?? retry.memory) as Row).project,kind === 'reverse' ? project : to);
    if (!id) assert.deepEqual(await run(input),retry);
  }
}
