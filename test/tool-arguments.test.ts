/** What a client with an older tool definition sends as text, and what has to stay text. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { operationSchemas, roomTools } from '../src/records/index.ts';
import { toolArguments } from '../src/service/tool-arguments.ts';

const tool = (name: string) => roomTools.find(one => one.name === name)?.inputSchema ?? (operationSchemas as Record<string, unknown>)[name];

test('text is read as the type the tool asks for', () => {
  const causes = [{ name: 'Library', count: 2, freed: 1 }];
  const sent = { action: 'explain', metric: 'Coverage', id: '16', causes: JSON.stringify(causes), path: '["Safe changes","Types"]', hypotheses: '[]' };
  assert.deepEqual(toolArguments(tool('department'), sent), { ...sent, id: 16, causes, path: ['Safe changes', 'Types'], hypotheses: [] });
  const changes = [{ field: 'priority', value: 1, expected: 2 }];
  assert.deepEqual(toolArguments(tool('update'), { id: 'pd-1', changes: JSON.stringify(changes) }), { id: 'pd-1', changes });
  assert.deepEqual(toolArguments(tool('list'), { count_only: 'true', limit: '5', view: 'brief' }), { count_only: true, limit: 5, view: 'brief' });
});

test('text that may be meant, and text of another type, stays as it was sent', () => {
  for (const [name, args] of [
    ['comment', { id: 'pd-1', body: '["a list in a comment"]' }],
    ['comment', { id: 'pd-1', body: '12' }],
    ['department', { metric: '12', path: 'Types', hypotheses: '{"a":1}' }],
    ['department', { id: '[1]', causes: '[{"name":' }],
    ['department', { unknown: '[1]' }],
    ['list', { limit: '"5"', count_only: '1' }],
    ['claim_acquire', { issue_id: 'pd-1', agent_label: 'null' }],
  ] as const) assert.deepEqual(toolArguments(tool(name), args), args, JSON.stringify(args));
  assert.deepEqual(toolArguments({ properties: { free: { description: 'any' }, either: { anyOf: [{ type: 'integer' }, { type: 'string' }] }, fixed: { const: 2 } } },
    { free: '1', either: '1', fixed: '2' }), { free: '1', either: '1', fixed: 2 });
  assert.deepEqual(toolArguments(undefined, { a: '1' }), { a: '1' });
});

test('every argument of every tool says what it takes, so none is left unread', () => {
  const all = [...roomTools.map(one => [one.name, one.inputSchema] as const), ...Object.entries(operationSchemas)];
  for (const [name, schema] of all) for (const [field, rule] of Object.entries((schema as { properties: Record<string, object> }).properties)) {
    assert.ok(['type', 'const', 'enum', 'anyOf', 'oneOf'].some(key => Object.hasOwn(rule, key)), `${name}.${field}`);
  }
});
