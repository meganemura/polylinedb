// Proves declared boundaries with in-memory imports; user stores and source files stay untouched.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { availableParallelism } from 'node:os';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, relative } from 'node:path';
import config from '../archstrict.config.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const cli = fileURLToPath(new URL('../node_modules/archstrict/dist/cli.js', import.meta.url));
function reportFields(value: unknown): Record<string, unknown> {
  assert.ok(value !== null && typeof value === 'object' && !Array.isArray(value), 'Expected an architecture report object');
  return Object.fromEntries(Object.entries(value));
}
function run(args: string[], expectedStatus: number, input?: string): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [cli, ...args], { cwd: root, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', status => {
      try {
        assert.equal(status, expectedStatus, `${stderr}\n${stdout}`);
        const report = reportFields(JSON.parse(stdout));
        assert.equal(report.error, undefined, JSON.stringify(report));
        resolve(report);
      } catch (error) {
        reject(error);
      }
    });
    child.stdin.end(input ?? '');
  });
}
// Each archstrict run is independent, so a pool sized to the CPUs runs them concurrently.
async function pooled<T>(tasks: (() => Promise<T>)[]): Promise<T[]> {
  const results: T[] = new Array(tasks.length);
  let next = 0;
  const worker = async () => {
    while (next < tasks.length) {
      const index = next++;
      results[index] = await tasks[index]!();
    }
  };
  await Promise.all(Array.from({ length: Math.min(availableParallelism(), tasks.length) }, worker));
  return results;
}
const baselineRun = run(['check', '--json'], 0);
const worker = 'src/service/index.ts';
const records = 'src/records/issues/issues.ts';
const transition = 'src/transition/index.ts';
const pathTo = (source: string, target: string) => {
  const path = relative(dirname(source), target);
  return path.startsWith('.') ? path : './' + path;
};
const modulePointer = (name: string) => {
  const index = config.declaredModules.findIndex(module => module.name === name);
  assert.ok(index >= 0, `Expected module ${name}`);
  return `declaredModules[${index}]`;
};
const capabilityPointer = (name: string) => {
  const index = config.edges.allowDeny.findIndex(rule => rule.source === `capability:${name}`);
  assert.ok(index >= 0, `Expected capability rule ${name}`);
  return `edges.allowDeny[${index}].allow`;
};
type Control = { name: string; path: string; statement: string; rule?: string; pointer?: string };
const controls: Control[] = [
  { name: 'human renderer cannot import cloud client', path: 'src/cli-human.ts', statement: "import { createCloudClient as proof } from './cloud-client/index.ts'; void proof;", rule: 'tag-boundary', pointer: capabilityPointer('cli-human') },
  { name: 'human renderer cannot import CLI commands', path: 'src/cli-human.ts', statement: "import { parseOperation as proof } from './cli-commands.ts'; void proof;", rule: 'tag-order', pointer: 'edges.order[0].sequence' },
  { name: 'human renderer cannot bypass records public surface', path: 'src/cli-human.ts', statement: "import { parseOperation as proof } from './records/issues/issues.ts'; void proof;", rule: 'public-surface-bypass', pointer: modulePointer('records/issues') },
  { name: 'private CLI commands', path: 'vite.config.ts', statement: "import { runCli as proof } from './src/cli-commands.ts'; void proof;", rule: 'public-surface-bypass', pointer: modulePointer('cli') },
  { name: 'CLI public cloud actions', path: 'src/cli.ts', statement: "import { createCloudClient as proof } from './cloud-client/index.ts'; void proof;" },
  { name: 'private OAuth implementation', path: 'src/cli.ts', statement: "import { createCloudAuth as proof } from './cloud-client/oauth.ts'; void proof;", rule: 'public-surface-bypass', pointer: modulePointer('cloud-client') },
  { name: 'Node to Worker', path: 'src/cli.ts', statement: `import { handleRequest as proof } from '${pathTo('src/cli.ts', worker)}'; void proof;`, rule: 'tag-boundary', pointer: 'edges.allowDeny[0].deny[0]' },
  { name: 'Worker to Node', path: worker, statement: `import { createCloudClient as proof } from '${pathTo(worker, 'src/cloud-client/index.ts')}'; void proof;`, rule: 'tag-boundary', pointer: 'edges.allowDeny[1].deny[0]' },
  { name: 'records to host', path: records, statement: `import { createCloudClient as proof } from '${pathTo(records, 'src/cloud-client/index.ts')}'; void proof;`, rule: 'tag-order', pointer: 'edges.order[0].sequence' },
  { name: 'portable Node builtin', path: records, statement: "import { readFileSync as proof } from 'node:fs'; void proof;", rule: 'tag-boundary', pointer: 'edges.allowDeny[2].deny[0]' },
  { name: 'Worker Node builtin', path: worker, statement: "import { readFileSync as proof } from 'node:fs'; void proof;", rule: 'tag-boundary', pointer: 'edges.allowDeny[3].deny[0]' },
  { name: 'public record commands', path: 'src/cli.ts', statement: "import { parseOperation as proof } from './records/index.ts'; void proof;" },
  { name: 'public record persistence', path: 'src/cli.ts', statement: "import { parseSnapshot as proof } from './records/persistence/persistence.ts'; void proof;" },
  { name: 'private issue behavior', path: 'src/cli.ts', statement: "import { parseOperation as proof } from './records/issues/issues.ts'; void proof;", rule: 'public-surface-bypass', pointer: modulePointer('records/issues') },
  { name: 'private schema history', path: 'src/cli.ts', statement: "import { SCHEMA_VERSION as proof } from './records/persistence/schema.ts'; void proof;", rule: 'public-surface-bypass', pointer: modulePointer('records/persistence') },
  { name: 'record domains read each other', path: records, statement: "import { claimDisplay as proof } from '../claims/claims.ts'; void proof;" },
  { name: 'record domain internals stay private', path: records, statement: "import { LAND_ORDER_STATEMENTS as proof } from '../land-order/land-order-sql.ts'; void proof;", rule: 'public-surface-bypass', pointer: modulePointer('records/land-order') },
  { name: 'schema reads domain SQL', path: 'src/records/persistence/schema.ts', statement: "import { LAND_ORDER_STATEMENTS as proof } from '../land-order/land-order-sql.ts'; void proof;" },
  { name: 'store below claims', path: 'src/records/store/sql.ts', statement: "import { claimDisplay as proof } from '../claims/claims.ts'; void proof;", rule: 'tag-order', pointer: 'edges.order[1].sequence' },
  { name: 'public local store', path: 'src/cli.ts', statement: "import { openStore as proof } from './local-store/index.ts'; void proof;" },
  { name: 'public workspace selection', path: 'src/cli.ts', statement: "import { selectConnection as proof } from './workspace/index.ts'; void proof;" },
  { name: 'private workspace settings', path: 'src/cli.ts', statement: "import { readConnections as proof } from './workspace/connections.ts'; void proof;", rule: 'public-surface-bypass', pointer: modulePointer('workspace') },
  { name: 'public host hooks', path: 'src/cli.ts', statement: "import { agentContext as proof } from './host-hooks/index.ts'; void proof;" },
  { name: 'public service handler', path: 'scripts/check-architecture.ts', statement: "import { handleRequest as proof } from '../src/service/index.ts'; void proof;" },
  { name: 'private Access verifier', path: 'scripts/check-architecture.ts', statement: "import { createAccessVerifier as proof } from '../src/service/access.ts'; void proof;", rule: 'public-surface-bypass', pointer: modulePointer('service') },
  { name: 'private dispatch module', path: 'scripts/check-architecture.ts', statement: "import { createDispatcher as proof } from '../src/service/dispatch.ts'; void proof;", rule: 'public-surface-bypass', pointer: modulePointer('service') },
  { name: 'private D1 adapter', path: 'scripts/check-architecture.ts', statement: "import { d1Executor as proof } from '../src/service/d1.ts'; void proof;", rule: 'public-surface-bypass', pointer: modulePointer('service') },
  { name: 'private ui page', path: 'src/service/index.ts', statement: "import { projectPage as proof } from './ui/pages.ts'; void proof;", rule: 'public-surface-bypass', pointer: modulePointer('service/ui') },
  { name: 'dispatch reads ui outcomes', path: 'src/service/dispatch.ts', statement: "import type { DispatchOutcome as Proof } from './ui/index.ts'; export type { Proof };" },
  { name: 'ui cannot reach dispatch', path: 'src/service/ui/html.ts', statement: "import { createDispatcher as proof } from '../dispatch.ts'; void proof;", rule: 'public-surface-bypass', pointer: modulePointer('service') },
  { name: 'cli serves public ui', path: 'src/cli.ts', statement: "import { serveUi as proof } from './service/ui/index.ts'; void proof;" },
  { name: 'cli cannot import the Worker', path: 'src/cli.ts', statement: "import { handleRequest as proof } from './service/index.ts'; void proof;", rule: 'tag-boundary', pointer: 'edges.allowDeny[0].deny[0]' },
  { name: 'ui Node builtin', path: 'src/service/ui/html.ts', statement: "import { readFileSync as proof } from 'node:fs'; void proof;", rule: 'tag-boundary', pointer: 'edges.allowDeny[2].deny[0]' },
  { name: 'ui cannot reach Access', path: 'src/service/ui/html.ts', statement: "import { createAccessVerifier as proof } from '../access.ts'; void proof;", rule: 'public-surface-bypass', pointer: modulePointer('service') },
  { name: 'store cannot import cloud client', path: 'src/local-store/index.ts', statement: "import { createCloudClient as proof } from '../cloud-client/index.ts'; void proof;", rule: 'tag-boundary', pointer: capabilityPointer('local-store') },
  { name: 'workspace cannot import hooks', path: 'src/workspace/index.ts', statement: "import { agentContext as proof } from '../host-hooks/index.ts'; void proof;", rule: 'tag-boundary', pointer: capabilityPointer('workspace') },
  { name: 'hooks cannot import workspace', path: 'src/host-hooks/index.ts', statement: "import { readConnections as proof } from '../workspace/index.ts'; void proof;", rule: 'tag-boundary', pointer: capabilityPointer('host-hooks') },
  { name: 'cloud client cannot import store', path: 'src/cloud-client/index.ts', statement: "import { openStore as proof } from '../local-store/index.ts'; void proof;", rule: 'tag-boundary', pointer: capabilityPointer('cloud-client') },
  { name: 'service cannot import workspace', path: worker, statement: "import { readConnections as proof } from '../workspace/index.ts'; void proof;", rule: 'tag-boundary', pointer: capabilityPointer('service') },
  { name: 'transition cannot import records', path: transition, statement: "import { parseOperation as proof } from '../records/index.ts'; void proof;", rule: 'tag-order', pointer: 'edges.order[0].sequence' },
  { name: 'transition cannot import service', path: transition, statement: "import { handleRequest as proof } from '../service/index.ts'; void proof;", rule: 'tag-order', pointer: 'edges.order[0].sequence' },
  { name: 'transition Node builtin', path: transition, statement: "import { readFileSync as proof } from 'node:fs'; void proof;", rule: 'tag-boundary', pointer: 'edges.allowDeny[2].deny[0]' },
  { name: 'private transition decision', path: 'src/cli.ts', statement: "import { decideIssueUpdate as proof } from './transition/issue-update.ts'; void proof;", rule: 'public-surface-bypass', pointer: modulePointer('transition') },
  { name: 'records public transition', path: records, statement: "import { decideIssueUpdate as proof } from '../transition/index.ts'; void proof;" },
];
const reports = await pooled(controls.map(control => () => {
  const content = readFileSync(new URL(`../${control.path}`, import.meta.url), 'utf8') + '\n' + control.statement + '\n';
  return run(['simulate', '--whole-project', '--json'], control.rule ? 1 : 0, JSON.stringify({ changes: [{ path: control.path, content }] }));
}));
const baseline = await baselineRun;
assert.deepEqual(baseline.violations, [], JSON.stringify(baseline.violations));
for (const [index, control] of controls.entries()) {
  const report = reports[index]!;
  assert.ok(Array.isArray(report.added), JSON.stringify(report));
  if (!control.rule) assert.deepEqual(report.added, [], control.name);
  else assert.ok(report.added.some((value: unknown) => {
    const violation = reportFields(value);
    const locations: unknown[] = Array.isArray(violation.config) ? violation.config : [violation.config];
    return violation.rule === control.rule && locations.some(location => location !== null && typeof location === 'object'
      && 'pointer' in location && location.pointer === control.pointer);
  }), `${control.name}: ${JSON.stringify(report.added)}`);
}
process.stdout.write(JSON.stringify({ modules: baseline.modules, edges: baseline.edges, type_leaks: baseline.typeLeaks,
  unresolved_specifiers: baseline.unresolvedSpecifiers, boundary_controls: controls.map(control => control.name) }) + '\n');
