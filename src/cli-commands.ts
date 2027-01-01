// Runs operational commands after the executable admits the Node runtime.
// Storage imports stay here so the bootstrap can reject an unsupported runtime before this graph loads.
import { createReadStream, existsSync, realpathSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { homedir, hostname } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { PolylinedbError } from './records/index.ts';
import { executeOperation, parseOperation, requiresExplicitLocalActor } from './records/index.ts';
import { actorKinds } from './transition/index.ts';
import type { Actor } from './transition/index.ts';
import type { Operation, OperationResult } from './records/index.ts';
import { parseMemoryId } from './records/index.ts';
import { renderHumanIssueRead, renderHumanRoleRead } from './cli-human.ts';
import { describeUnexpectedError } from './cli-diagnostics.ts';
import { initializeStore, localReport, openStore, upgradeStore, exportHistoricalSnapshot } from "./local-store/index.ts";
import { readRepositoryDefaults, writeRepositoryDefaults, repositoryConfigPath, validateRepositoryDefaults, useRepositoryConnection } from "./workspace/index.ts";
import type { RepositoryConfiguration, SelectedConnection } from "./workspace/index.ts";
import { addConnection, defaultConnection, readConnections, requireConnection, selectConnection } from "./workspace/index.ts";
import { canonicalSnapshot, parseSnapshot, convertSnapshotV2, convertSnapshotV3, convertSnapshotV4, convertSnapshotV5, convertSnapshotV6, convertSnapshotV7, convertSnapshotV8, convertSnapshotV9, convertSnapshotV10, convertSnapshotV11, convertSnapshotV12, convertSnapshotV13 } from './records/persistence/persistence.ts';
import { parsePrefix, parseIssueId, parseRequestId } from './records/index.ts';
import { agentContext, installAgentHost, parseAgentHost, removeAgentHost } from "./host-hooks/index.ts";
import { help } from './cli-help.ts';
import { defaultMaxDurationSeconds, maximumMaxDurationSeconds, keepaliveExitCodes, runKeepalive } from './cli-keepalive.ts';
import { defaultStopWaitMinutes, followWatch, markWatch, maximumStopWaitMinutes, parseStopHost, stopWatch, watchDirectory } from './cli-watch.ts';
import type { FeedReader, WatchStore } from './cli-watch.ts';

type CloudClientModule = typeof import('./cloud-client/index.ts');
let cloudClientModule: CloudClientModule | undefined;
// The local /ui server loads node:http, which no other local command needs, so only `pd ui` loads it.
const loadLocalUi = () => import('./cli-ui.ts');
async function loadCloudClient(): Promise<CloudClientModule> {
  if (cloudClientModule === undefined) cloudClientModule = await import('./cloud-client/index.ts');
  return cloudClientModule;
}

/** The nearest directory that holds .git, which a worktree has too, or the directory itself outside a repository. */
function checkoutRoot(directory: string): string {
  const start = realpathSync(directory);
  for (let current = start; ; current = dirname(current)) {
    if (existsSync(join(current, '.git'))) return current;
    if (dirname(current) === current) return start;
  }
}

const fields = ['tool', 'project', 'body', 'status', 'type', 'priority', 'labels'];
const globals = ['connection', 'data-dir', 'actor', 'actor-kind', 'prefix'];
const commandFlags: Record<string, readonly string[]> = {
  auth: [],
  report: ['project','from','until','file'],
  upgrade: [], snapshot_convert: ['file', 'output', 'from'],
  resource_list: [], resource_live: ['tool', 'project', 'after', 'limit'], resource_add: ['kind', 'name', 'expected-revision', 'request-id'],
  resource_update: ['seq', 'expected-revision', 'external-id', 'mark', 'evidence', 'claim-proof', 'request-id'],
  land_order_list: [], land_order_add: ['later', 'earlier', 'expected-revision', 'request-id'], land_order_remove: ['later', 'earlier', 'expected-revision', 'request-id'],
  dependency_list: ['after', 'limit'], dependency_add: ['dependent', 'blocker', 'expected-revision', 'request-id'], dependency_remove: ['dependent', 'blocker', 'expected-revision', 'request-id'],
  claim_show: [], claim_list: ['tool', 'project', 'after', 'limit'],
  claim_acquire: ['incarnation', 'session-id', 'ttl', 'agent-label', 'request-id'],
  claim_keepalive: ['claim-proof', 'ttl', 'max-duration', 'pid', 'kill-on-loss'],
  claim_renew: ['claim-proof', 'expected-revision', 'ttl', 'request-id'], claim_report: ['claim-proof', 'kind', 'text', 'request-id'], claim_release: ['claim-proof', 'expected-revision', 'request-id'],
  claim_handoff: ['claim-proof', 'expected-revision', 'tip', 'summary', 'summary-file', 'request-id'],
  item_ask: ['option', 'recommended', 'request-id'], item_check: ['request-id'],
  item_answer: ['note'], item_meet: [], item_waive: [], item_withdraw: [],
  changes: ['since', 'incarnation', 'project', 'issue', 'kind', 'limit', 'head'],
  'owner-waits': ['tool', 'project', 'after', 'limit'],
  wait: ['since', 'incarnation', 'project', 'issue', 'kind', 'timeout'],
  ready: ['tool', 'project', 'type', 'priority', 'label', 'after', 'limit'], blocked: ['tool', 'project', 'type', 'priority', 'label', 'after', 'limit'],
  memory_create: ['project', 'title', 'body', 'body-file', 'request-id'],
  memory_show: ['project'], memory_list: ['project', 'after', 'limit'], memory_search: ['project', 'after', 'limit'],
  memory_update: ['project', 'title', 'body', 'body-file', 'expected'], memory_delete: ['project', 'expected'],
  memory_context: ['project', 'after', 'limit', 'max-bytes', 'with-revision'],
  role_put: ['project', 'title', 'charter', 'charter-file', 'reports-to', 'expected', 'request-id'],
  role_show: ['project', 'after'], role_list: ['project'],
  role_hold: ['project', 'session-id', 'agent-label', 'replace', 'reason', 'request-id'],
  role_report: ['hold-proof', 'kind', 'text', 'waiting-on', 'next-wake-at', 'request-id'],
  role_leave: ['hold-proof', 'reason', 'request-id'],
  agent_install: [], agent_remove: [], agent_context: [],
  watch_mark: ['add', 'remove'], watch_follow: [], watch_stop: ['wait-minutes'],
  my_add: ['due', 'note', 'priority', 'by', 'request-id'], my_list: ['done'],
  projects: [], project_rename: ['prefix'],
  connection: ['url'],
  ui: ['port'],
  init: ['stealth', 'tool', 'project'],
  context: ['project', 'role', 'max-bytes', 'since-seq', 'after'],
  start: ['project', 'role', 'session-id', 'agent-label', 'ttl', 'replace', 'reason', 'ack-seq', 'request-id'],
  ask: ['project', 'work', 'body', 'body-file', 'role', 'from-role', 'session-id', 'expires-in', 'ack-seq', 'request-id'],
  handoff: ['project', 'to', 'next', 'summary', 'summary-file', 'evidence', 'role', 'from-role', 'session-id', 'expires-in', 'ack-seq', 'request-id'],
  done: ['project', 'role', 'session-id', 'result', 'evidence', 'decline', 'cancel', 'return', 'reason', 'decision', 'counterexample', 'repro', 'unresolved', 'source-ref', 'supersedes', 'ack-seq', 'request-id'],
  export: ['file', 'historical'], import: ['file'], actor: [], show: ['with-land-order'],
  create: ['tool', 'project', 'body', 'body-file', 'type', 'status', 'priority', 'label', 'parent', 'discovered-from', 'request-id'],
  comment: ['body', 'body-file', 'handle', 'via', 'reply-to'], comment_edit: ['body', 'body-file', 'expected'],
  star: ['handle'], unstar: ['handle'], post: ['project', 'body', 'body-file', 'handle', 'via', 'reply-to'], posts: ['project', 'handle', 'min-stars', 'since', 'after', 'limit'],
  update: ['tool', 'project', 'body', 'body-file', 'type', 'status', 'priority', 'label', 'clear-labels', 'expect', 'force', 'reason', 'resources-reason', 'claim-proof',
    'role', 'session-id', 'note', 'next', 'evidence', 'blocker', 'clear-blocker', 'decision', 'counterexample', 'repro', 'unresolved', 'source-ref', 'supersedes', 'retract', 'retract-reason', 'ack-seq', 'request-id'],
  close: ['expected', 'force', 'reason', 'resources-reason', 'claim-proof'], reopen: ['expected', 'claim-proof'],
  list: ['tool', 'project', 'status', 'type', 'priority', 'label', 'after', 'limit', 'claimed', 'with-land-order'],
  search: ['tool', 'project', 'status', 'type', 'priority', 'label', 'after', 'limit'],
};
for (const command of ['list', 'search', 'ready', 'blocked']) commandFlags[command] = [...commandFlags[command], 'view', 'count-only'];
for (const command of ['create', 'show', 'list', 'search', 'comment', 'comment_edit', 'update', 'close', 'reopen']) commandFlags[command] = [...(commandFlags[command] ?? []), 'observed-memory-revision'];
// Each item verb names what the caller does; the first two add an item, the rest move one from open to the state named here.
const itemAdds: Record<string, 'ask' | 'check'> = { item_ask: 'ask', item_check: 'check' };
const itemMoves: Record<string, 'answered' | 'met' | 'waived' | 'withdrawn'> = { item_answer: 'answered', item_meet: 'met', item_waive: 'waived', item_withdraw: 'withdrawn' };
type PrefixSource = 'flag' | 'repository' | 'builtin';
type PrefixOrigin = { prefix: string; prefix_source: PrefixSource };
function plainRecord(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null ? value as Record<string, unknown> : undefined;
}
function shorthandNotFoundId(error: PolylinedbError): string | undefined {
  if (error.status !== 404) return undefined;
  const details = plainRecord(error.details);
  if (details === undefined) return undefined;
  const keys = Object.keys(details);
  if (error.code === 'not_found' && keys.length === 1 && typeof details.id === 'string') return details.id;
  if (error.code === 'memory_not_found' && keys.length === 2 && typeof details.id === 'string' && typeof details.project === 'string') return details.id;
  return undefined;
}
async function executeWithPrefixOrigin<T>(origins: ReadonlyMap<string, PrefixOrigin>, execute: () => Promise<T>): Promise<T> {
  try { return await execute(); }
  catch (error: unknown) {
    if (!(error instanceof PolylinedbError)) throw error;
    const id = shorthandNotFoundId(error);
    const origin = id === undefined ? undefined : origins.get(id);
    if (origin === undefined) throw error;
    const details = plainRecord(error.details);
    if (details === undefined) throw error;
    throw new PolylinedbError(error.code, error.message, error.status, { ...details, ...origin });
  }
}
// The refusal carries no details so that released clients still decode it; the CLI reads the entries itself and reports them beside it.
async function withRemainingResources(operation: Operation, execute: (operation: Operation) => Promise<OperationResult>): Promise<OperationResult> {
  try { return await execute(operation); }
  catch (error: unknown) {
    if (!(error instanceof PolylinedbError) || error.code !== 'resources_remaining' || (operation.op !== 'close' && operation.op !== 'update')) throw error;
    let listed: OperationResult;
    try { listed = await execute({ op: 'resource_list', issue_id: operation.id }); } catch { throw error; }
    if (!('resources' in listed)) throw error;
    throw new PolylinedbError(error.code, error.message, error.status, { resources: listed.resources.filter(resource => resource.state !== 'verified_deleted') });
  }
}
function invalid(message: string): never { throw new PolylinedbError('invalid_input', message, 400); }
function writeOperationResult(operation: Operation, result: OperationResult, human: boolean): void {
  if (!human) {
    process.stdout.write(JSON.stringify(result) + '\n');
    return;
  }
  if ('counts' in result) {
    process.stdout.write(result.counts.map(row => row.status + '  P' + row.priority + '  ' + row.count).join('\n') + '\n');
    return;
  }
  const terminal = { stdoutIsTTY: process.stdout.isTTY, env: process.env };
  if (operation.op === 'show' && 'issue' in result && 'comments' in result) {
    process.stdout.write(renderHumanIssueRead({ command: 'show', result }, terminal) + '\n');
    return;
  }
  if ((operation.op === 'list' || operation.op === 'search') && 'issues' in result && 'next_cursor' in result) {
    process.stdout.write(renderHumanIssueRead({ command: operation.op, result }, terminal) + '\n');
    return;
  }
  if (operation.op === 'role_show' && 'role' in result && 'history' in result) {
    process.stdout.write(renderHumanRoleRead({ command: 'role_show', result }, terminal) + '\n');
    return;
  }
  if (operation.op === 'role_list' && 'team' in result) {
    process.stdout.write(renderHumanRoleRead({ command: 'role_list', result }, terminal) + '\n');
    return;
  }
  throw new Error('Issue read returned an unexpected result shape');
}
function parseArgument<T>(parser: (value: unknown) => T, value: unknown): T {
  try { return parser(value); }
  catch (error) { return invalid(error instanceof Error ? error.message : 'Invalid argument'); }
}
function integer(value: string): number {
  if (!/^(0|[1-9][0-9]*)$/.test(value)) invalid('Expected an unsigned integer');
  const number = Number(value);
  if (!Number.isSafeInteger(number)) invalid('Integer exceeds the safe range');
  return number;
}
// Where a connection with no directory of its own stores data.
function storageRoot(): string {
  return join(process.env.XDG_DATA_HOME && isAbsolute(process.env.XDG_DATA_HOME)
    ? process.env.XDG_DATA_HOME : join(homedir(), '.local', 'share'), 'polylinedb');
}
// Runs one operation at a time against the selected store, for a command that reads the store outside the ordinary one-operation flow.
function feedReader(selected: SelectedConnection, actor: Actor | undefined): FeedReader {
  let cloud: ReturnType<CloudClientModule['createCloudClient']> | undefined;
  return async operation => {
    if (selected.kind === 'cloud') {
      cloud ??= (await loadCloudClient()).createCloudClient(selected);
      return cloud.execute(operation);
    }
    if (actor === undefined) invalid('Local connection requires an actor');
    const store = openStore({ directory: selected.directory });
    try { return await executeOperation(store.db, operation, actor, { kind: 'local', database_path: join(selected.directory, 'polylinedb.sqlite') }); }
    finally { store.close(); }
  };
}
async function readInput(path: string, maximum: number): Promise<string> {
  const input = path === '-' ? process.stdin : createReadStream(path);
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of input) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    length += bytes.length;
    if (length > maximum) invalid(`Input exceeds ${maximum} UTF-8 bytes`);
    chunks.push(bytes);
  }
  try { return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)); }
  catch { return invalid('Input must be valid UTF-8'); }
}
async function main(argv: readonly string[]): Promise<void> {
  const args = argv;
  if (args.length === 0) {
    process.stdout.write(help);
    return;
  }
  const flags = new Map<string, string[]>();
  const positionals: string[] = [];
  let optionsEnded = false;
  let human = false;
  let jsonRequested = false;
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (optionsEnded) { positionals.push(arg); continue; }
    if (arg === '--') { optionsEnded = true; continue; }
    if (arg === '--help' || arg === '-h') { process.stdout.write(help); return; }
    if (arg === '--json') { jsonRequested = true; continue; }
    if (arg === '--human') {
      if (human) invalid('Duplicate flag --human');
      human = true;
      continue;
    }
    if (!arg.startsWith('-')) { positionals.push(arg); continue; }
    if (!arg.startsWith('--')) invalid(`Unknown flag ${arg}`);
    const name = arg.slice(2);
    if (![...globals, ...Object.values(commandFlags).flat()].includes(name)) invalid(`Unknown flag ${arg}`);
    const value = ['count-only', 'clear-labels', 'stealth', 'with-revision', 'force', 'historical', 'kill-on-loss', 'with-land-order', 'replace', 'head', 'clear-blocker', 'decline', 'cancel', 'return', 'done'].includes(name) ? 'true' : args[++index];
    if (value === undefined || value === '--' || (value.startsWith('--') && value !== '--help')) invalid(`Missing value for ${arg}`);
    const previous = flags.get(name) ?? [];
    if (previous.length && !['label', 'expect', 'issue', 'kind', 'option', 'add', 'remove'].includes(name)) invalid(`Duplicate flag ${arg}`);
    flags.set(name, [...previous, value]);
  }
  const [first, ...rest] = positionals;
  // An issue ID never reads "edit", so `comment edit` cannot shadow `comment ID`.
  const nested = first === 'memory' || first === 'snapshot' || first === 'agent' || first === 'watch' || first === 'dependency' || first === 'claim' || first === 'land-order' || first === 'resource' || first === 'item' || first === 'project' || first === 'role' || first === 'my'
    || (first === 'comment' && rest[0] === 'edit');
  const command = nested ? `${first === 'land-order' ? 'land_order' : first}_${rest[0] ?? ''}` : first;
  const operands = nested ? rest.slice(1) : rest;
  if (!command || !Object.hasOwn(commandFlags, command)) invalid('Unknown command');
  if (human && jsonRequested) invalid('--human conflicts with --json');
  if (human && !['show', 'list', 'search', 'role_show', 'role_list'].includes(command)) invalid('--human supports only show, list, search, role show, and role list');
  for (const name of flags.keys()) {
    if (!globals.includes(name) && !commandFlags[command].includes(name)) invalid(`Flag --${name} is not valid for ${command}`);
  }
  const needsOperand = ['show', 'search', 'comment', 'update', 'close', 'reopen', 'start', 'ask', 'handoff', 'done', 'memory_show', 'memory_search', 'memory_update', 'memory_delete', 'agent_install', 'agent_remove', 'agent_context', 'dependency_list', 'land_order_list', 'resource_list', 'resource_add', 'resource_update', 'claim_show', 'claim_acquire', 'role_put', 'role_show', 'role_hold'].includes(command);
  const commentOperands = command === 'comment_edit' || command === 'star' || command === 'unstar';
  const itemOperands = Object.hasOwn(itemAdds, command) ? 2 : Object.hasOwn(itemMoves, command) ? 3 : undefined;
  // `watch mark` names a folder and any number of issues, so the watch commands count their own operands.
  if (!['connection', 'auth', 'claim_keepalive', 'watch_mark', 'watch_follow', 'watch_stop'].includes(command)
    && operands.length !== (itemOperands ?? (commentOperands || command === 'project_rename' ? 2 : needsOperand || command === 'my_add' ? 1 : 0))) invalid(`Invalid arguments for ${command}`);
  const one = (name: string) => flags.get(name)?.[0];
  if (command === 'snapshot_convert') {
    if ([...flags.keys()].some(key => !['file', 'output', 'from'].includes(key))) invalid('Snapshot conversion accepts only --file, --output and --from');
    const file = one('file');
    if (file === undefined) invalid('Snapshot conversion requires --file');
    let source: unknown;
    try { source = JSON.parse(await readInput(file, 16 * 1024 * 1024)); }
    catch (error) { if (error instanceof SyntaxError) invalid('Snapshot must contain valid JSON'); throw error; }
    const converters = { '2': convertSnapshotV2, '3': convertSnapshotV3, '4': convertSnapshotV4, '5': convertSnapshotV5, '6': convertSnapshotV6, '7': convertSnapshotV7, '8': convertSnapshotV8, '9': convertSnapshotV9, '10': convertSnapshotV10, '11': convertSnapshotV11, '12': convertSnapshotV12, '13': convertSnapshotV13 };
    const from = one('from') ?? '2';
    if (!Object.hasOwn(converters, from)) invalid('Snapshot --from must be 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12 or 13');
    const converted = converters[from as keyof typeof converters](source);
    const content = canonicalSnapshot(converted) + '\n';
    const output = one('output') ?? '-';
    if (output === '-') process.stdout.write(content);
    else {
      await writeFile(output, content, { flag: 'wx', mode: 0o600 });
      process.stdout.write(JSON.stringify({ file: output, version: converted.version, sha256: createHash('sha256').update(canonicalSnapshot(converted)).digest('hex') }) + '\n');
    }
    return;
  }
  if (command.startsWith('agent_')) {
    if ([...flags.keys()].some(name => globals.includes(name))) invalid('Agent hook commands do not accept connection selectors');
    const host = parseAgentHost(operands[0]);
    if (command === 'agent_install') process.stdout.write(JSON.stringify(installAgentHost(host)) + '\n');
    else if (command === 'agent_remove') process.stdout.write(JSON.stringify(removeAgentHost(host)) + '\n');
    else {
      let input = '';
      try { input = await readInput('-', 1024 * 1024); } catch { }
      process.stdout.write(JSON.stringify(agentContext(host, input)) + '\n');
    }
    return;
  }
  // The watch commands read the feed outside the ordinary one-operation flow, so they select their store here.
  // `watch stop` selects it inside its own guarantee: it is the body of a host Stop hook and must answer even when the selection fails.
  if (command.startsWith('watch_')) {
    const open = () => {
      const repository = readRepositoryDefaults();
      const selected = selectConnection({ connection: one('connection'), directory: one('data-dir'), environment: process.env,
        repository, ...readConnections(), fallbackDirectory: storageRoot() });
      const named = one('actor') ?? process.env.POLYLINEDB_ACTOR ?? repository?.actor ?? 'local:reader';
      const requested = one('actor-kind') ?? process.env.POLYLINEDB_ACTOR_KIND;
      const kind = requested === undefined ? 'human' : actorKinds.find(kind => kind === requested) ?? invalid('The actor kind must be human or agent');
      return { selected, prefix: parseArgument(parsePrefix, one('prefix') ?? repository?.prefix ?? 'pd'),
        execute: feedReader(selected, selected.kind === 'cloud' ? undefined : { id: named, kind }) };
    };
    if (command === 'watch_stop') {
      if (operands.length !== 2) invalid('Stopping takes a host and a watch folder');
      const host = parseStopHost(operands[0]);
      const folder = watchDirectory(operands[1]);
      const minutes = one('wait-minutes') === undefined ? defaultStopWaitMinutes : integer(one('wait-minutes') ?? '');
      if (minutes > maximumStopWaitMinutes) invalid(`--wait-minutes must be from 0 through ${maximumStopWaitMinutes}`);
      let event = '';
      try { event = await readInput('-', 1024 * 1024); } catch { }
      let answer: Record<string, unknown> = {};
      // Every runtime failure allows the stop: a connection that no longer resolves, a store that cannot answer, a damaged watch.
      try { answer = await stopWatch({ host, event, directory: folder, waitMinutes: minutes, execute: open().execute, environment: process.env }); }
      catch { answer = {}; }
      await new Promise<void>(written => { process.stdout.write(JSON.stringify(answer) + '\n', () => { written(); }); });
      // A wait an interrupt left running would keep the hook alive after the host has its answer.
      process.exit(0);
    }
    const { selected, prefix: watched, execute } = open();
    const store: WatchStore = selected.kind === 'local' ? { kind: 'local', data_dir: selected.directory } : { kind: 'cloud', url: selected.url };
    const directory = watchDirectory(operands[0] ?? '');
    if (command === 'watch_follow') {
      if (operands.length !== 1) invalid('Following takes one watch folder');
      // A watcher is ended by the host that started it, so a signal is a success rather than a failure.
      for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => { process.exit(0); });
      await followWatch({ directory, store, execute, out: text => { process.stdout.write(text); } });
      return;
    }
    const expand = (value: string) => parseArgument(parseIssueId, /^[0-9]+(?:\.[0-9]+)*$/.test(value) ? `${watched}-${value}` : value);
    process.stdout.write(JSON.stringify(await markWatch({ directory, issue_ids: operands.slice(1).map(expand),
      add: (flags.get('add') ?? []).map(expand), remove: (flags.get('remove') ?? []).map(expand),
      connection: selected.name, store, execute })) + '\n');
    return;
  }
  if (command === 'auth') {
    if (operands.length !== 1 || !['login', 'status', 'logout'].includes(operands[0])) invalid('Authentication requires login, status, or logout');
    if (Array.from(flags.keys()).some(name => name !== 'connection')) invalid('Authentication accepts only --connection and --json');
  }
  if (command === 'connection') {
    const [action, name] = operands;
    const allowed = action === 'add' ? ['data-dir', 'url'] : [];
    if (Array.from(flags.keys()).some(flag => !allowed.includes(flag))) invalid(`Invalid flags for connection ${action}`);
    if (action === 'list' && operands.length === 1) {
      const current = readConnections();
      process.stdout.write(JSON.stringify({ connections: current.connections.map(connection => ({ name: connection.name,
        ...connection.definition, default: connection.name === current.defaultName })) }) + '\n');
      return;
    }
    if (operands.length !== 2 || !['add', 'use', 'default'].includes(action)) invalid('Invalid connection command');
    if (action === 'add') {
      const directory = one('data-dir');
      const url = one('url');
      if ((directory === undefined) === (url === undefined)) invalid('Connection add requires exactly one of --data-dir or --url');
      const connection = addConnection(name, directory !== undefined ? { kind: 'local', data_dir: directory } : { kind: 'cloud', url: url ?? '' });
      process.stdout.write(JSON.stringify({ name: connection.name, ...connection.definition }) + '\n');
    } else {
      requireConnection(name, readConnections().connections);
      if (action === 'default') { defaultConnection(name); process.stdout.write(JSON.stringify({ connection: name }) + '\n'); }
      else { const config_path = useRepositoryConnection(name); process.stdout.write(JSON.stringify({ connection: name, config_path }) + '\n'); }
    }
    return;
  }
  const defaults = readRepositoryDefaults();
  const explicitPrefix = one('prefix');
  const prefixSource: PrefixSource = explicitPrefix !== undefined ? 'flag' : defaults !== undefined ? 'repository' : 'builtin';
  const prefix = parseArgument(parsePrefix, explicitPrefix ?? defaults?.prefix ?? 'pd');
  const prefixOrigin: PrefixOrigin = { prefix, prefix_source: prefixSource };
  const shorthandOrigins = new Map<string, PrefixOrigin>();
  const dataRoot = storageRoot();
  const configPath = repositoryConfigPath();
  const stealth = command === 'init' && configPath !== undefined;
  if (command === 'init' && flags.has('stealth') && !stealth) invalid('Stealth initialization requires a Git working tree');
  const current = readConnections();
  const selected = selectConnection({ connection: one('connection'), directory: one('data-dir'), environment: process.env,
    repository: defaults, ...current, fallbackDirectory: stealth ? join(dataRoot, 'stores', randomUUID()) : dataRoot });
  if (command === 'auth') {
    if (selected.kind !== 'cloud') invalid('Authentication requires a cloud connection');
    const cloud = (await loadCloudClient()).createCloudClient(selected);
    const result = operands[0] === 'login' ? await cloud.login(url => { process.stderr.write(url + '\n'); })
      : operands[0] === 'status' ? await cloud.status() : await cloud.logout();
    process.stdout.write(JSON.stringify(result) + '\n');
    return;
  }
  const tool = one('tool') ?? defaults?.tool;
  const project = one('project') ?? defaults?.project;
  const actor = selected.kind === 'cloud' ? undefined : one('actor') ?? process.env.POLYLINEDB_ACTOR ?? defaults?.actor ?? 'local:reader';
  if (selected.kind === 'cloud' && one('actor') !== undefined) invalid('Cloud connections derive the actor from authentication; --actor is not accepted');
  if (selected.kind === 'cloud' && one('actor-kind') !== undefined) invalid('Cloud connections derive the actor kind from authentication; --actor-kind is not accepted');
  const requestedKind = one('actor-kind') ?? process.env.POLYLINEDB_ACTOR_KIND;
  const actorKind = requestedKind === undefined ? 'human' : actorKinds.find(kind => kind === requestedKind) ?? invalid('The actor kind must be human or agent');
  if (selected.kind === 'local' && actorKind === 'agent' && one('actor') === undefined && !process.env.POLYLINEDB_ACTOR) invalid('An agent needs its own --actor or POLYLINEDB_ACTOR; the repository actor is shared');
  if (actor !== undefined && (!actor.trim() || /\p{Cc}/u.test(actor) || Buffer.byteLength(actor) > 256)) invalid('Invalid actor identity');
  const deriveSessionId = (identity: string): string => {
    const explicit = one('session-id') ?? process.env.POLYLINEDB_SESSION_ID;
    if (explicit !== undefined) return explicit;
    // Every agent on a cloud connection shares one actor, so the machine and the checkout keep two agents from holding one lease together.
    const hex = createHash('sha256').update(JSON.stringify(['polylinedb-session', identity, hostname(), checkoutRoot(process.cwd())])).digest('hex');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
  };
  const runTeamOperation = async (operation: Operation) => {
    if (selected.kind === 'cloud') {
      const cloud = await loadCloudClient();
      return cloud.createCloudClient(selected).execute(operation);
    }
    const store = openStore({ directory: selected.directory });
    try {
      return await executeOperation(store.db, operation, { id: actor ?? 'local:reader', kind: actorKind }, { kind: 'local', database_path: join(selected.directory, 'polylinedb.sqlite') });
    } finally { store.close(); }
  };
  if (command === 'context') {
    const base = {
      mode: selected.kind, connection: selected.name, source: selected.source,
      ...(selected.kind === 'local' ? { data_dir: selected.directory, database_path: join(selected.directory, 'polylinedb.sqlite'), actor }
        : { url: selected.url, actor_source: 'authenticated' }), tool, project, prefix, config_path: configPath ?? null,
    };
    const requestedTeam = one('role') !== undefined || one('max-bytes') !== undefined || one('since-seq') !== undefined || one('after') !== undefined || one('project') !== undefined;
    // Preserve zero-network legacy `pd context` on cloud connections unless team options were explicitly requested.
    if (project !== undefined && (selected.kind === 'local' || requestedTeam)) {
      const teamRaw: Record<string, unknown> = { op: 'team_context', project };
      if (one('role') !== undefined) teamRaw.role = one('role');
      if (one('max-bytes') !== undefined) teamRaw.max_bytes = integer(one('max-bytes') ?? '');
      if (one('since-seq') !== undefined) teamRaw.since_seq = integer(one('since-seq') ?? '');
      if (one('after') !== undefined) teamRaw.after = one('after');
      try {
        const teamOut = await runTeamOperation(parseOperation(teamRaw));
        process.stdout.write(JSON.stringify({ ...base, ...teamOut }) + '\n');
        return;
      } catch (error) {
        if (requestedTeam) throw error;
      }
    } else if (requestedTeam) {
      invalid('context with team options requires --project or repository project defaults');
    }
    process.stdout.write(JSON.stringify(base) + '\n');
    return;
  }
  const teamUpdateFlagNames = ['note', 'next', 'evidence', 'blocker', 'clear-blocker', 'decision', 'counterexample', 'repro', 'unresolved', 'retract', 'ack-seq'];
  const isTeamUpdate = command === 'update' && !flags.has('expect') && teamUpdateFlagNames.some(flag => flags.has(flag));
  if (command === 'start' || command === 'ask' || command === 'handoff' || command === 'done' || isTeamUpdate) {
    if (selected.kind === 'local' && one('actor') === undefined && !process.env.POLYLINEDB_ACTOR && !defaults?.actor) {
      invalid('An explicit --actor, POLYLINEDB_ACTOR, or repository actor is required');
    }
    if (project === undefined) invalid(`${command} requires --project or repository project defaults`);
    // Without --prefix the store numbers a new request or knowledge entry like its work, which can be of another project than this repository's.
    const namedPrefix = explicitPrefix === undefined ? {} : { prefix };
    const expandTarget = (value: string): string => /^[0-9]+(?:\.[0-9]+)*$/.test(value) ? `${prefix}-${value}` : value;
    const knowledgeFromFlags = (): Record<string, unknown> | undefined => {
      const kinds = (['decision', 'counterexample', 'repro', 'unresolved'] as const).filter(k => one(k) !== undefined);
      if (kinds.length > 1) invalid('Provide at most one of --decision, --counterexample, --repro, or --unresolved');
      if (kinds.length === 0) return undefined;
      const kind = kinds[0]!;
      return {
        kind,
        summary: one(kind),
        ...(one('reason') !== undefined ? { reason: one('reason') } : {}),
        ...(one('source-ref') !== undefined ? { source_ref: one('source-ref') } : {}),
        ...(one('supersedes') !== undefined ? { supersedes_id: one('supersedes') } : {}),
      };
    };
    const sessionId = deriveSessionId(actor ?? selected.name ?? 'cloud');
    const requestId = one('request-id') ?? randomUUID();
    const ackSeq = one('ack-seq') === undefined ? undefined : integer(one('ack-seq') ?? '');
    let teamRaw: Record<string, unknown>;
    if (command === 'start') {
      teamRaw = {
        op: 'team_start',
        project,
        target: expandTarget(operands[0] ?? ''),
        session_id: sessionId,
        request_id: requestId,
        ...(one('role') !== undefined ? { role: one('role') } : {}),
        ...(one('agent-label') !== undefined ? { agent_label: one('agent-label') } : {}),
        ...(one('ttl') !== undefined ? { ttl: integer(one('ttl') ?? '') } : {}),
        ...(flags.has('replace') ? { replace: true } : {}),
        ...(one('reason') !== undefined ? { reason: one('reason') } : {}),
        ...(ackSeq !== undefined ? { ack_seq: ackSeq } : {}),
      };
    } else if (isTeamUpdate) {
      const knowledge = knowledgeFromFlags();
      teamRaw = {
        op: 'team_update',
        project,
        work_id: expandTarget(operands[0] ?? ''),
        session_id: sessionId,
        request_id: requestId,
        ...namedPrefix,
        ...(one('role') !== undefined ? { role: one('role') } : {}),
        ...(one('note') !== undefined ? { note: one('note') } : {}),
        ...(one('next') !== undefined ? { next_step: one('next') } : {}),
        ...(one('evidence') !== undefined ? { evidence: one('evidence') } : {}),
        ...(one('blocker') !== undefined ? { blocker: one('blocker') } : {}),
        ...(flags.has('clear-blocker') ? { clear_blocker: true } : {}),
        ...(knowledge !== undefined ? { knowledge } : {}),
        ...(one('retract') !== undefined ? { retract_knowledge_id: one('retract') } : {}),
        ...(one('retract-reason') !== undefined ? { retract_reason: one('retract-reason') } : {}),
        ...(ackSeq !== undefined ? { ack_seq: ackSeq } : {}),
      };
    } else if (command === 'ask') {
      const bodyFile = one('body-file');
      if (one('body') !== undefined && bodyFile !== undefined) invalid('Use either --body or --body-file');
      const bodyText = bodyFile !== undefined ? await readInput(bodyFile, 65536) : one('body');
      if (one('work') === undefined) invalid('ask requires --work ISSUE_ID');
      teamRaw = {
        op: 'team_ask',
        project,
        to_role: operands[0] ?? '',
        work_id: expandTarget(one('work') ?? ''),
        body: bodyText,
        session_id: sessionId,
        request_id: requestId,
        ...namedPrefix,
        ...(one('from-role') !== undefined || one('role') !== undefined ? { from_role: one('from-role') ?? one('role') } : {}),
        ...(one('expires-in') !== undefined ? { expires_in: integer(one('expires-in') ?? '') } : {}),
        ...(ackSeq !== undefined ? { ack_seq: ackSeq } : {}),
      };
    } else if (command === 'handoff') {
      const summaryFile = one('summary-file');
      if (one('summary') !== undefined && summaryFile !== undefined) invalid('Use either --summary or --summary-file');
      const summaryText = summaryFile !== undefined ? await readInput(summaryFile, 65536) : one('summary');
      if (one('to') === undefined) invalid('handoff requires --to ROLE_SLUG');
      if (one('next') === undefined) invalid('handoff requires --next TEXT');
      teamRaw = {
        op: 'team_handoff',
        project,
        work_id: expandTarget(operands[0] ?? ''),
        to_role: one('to'),
        next_step: one('next'),
        session_id: sessionId,
        request_id: requestId,
        ...namedPrefix,
        ...(summaryText !== undefined ? { summary: summaryText } : {}),
        ...(one('evidence') !== undefined ? { evidence: one('evidence') } : {}),
        ...(one('from-role') !== undefined || one('role') !== undefined ? { from_role: one('from-role') ?? one('role') } : {}),
        ...(one('expires-in') !== undefined ? { expires_in: integer(one('expires-in') ?? '') } : {}),
        ...(ackSeq !== undefined ? { ack_seq: ackSeq } : {}),
      };
    } else {
      const outcomes = (['decline', 'cancel', 'return'] as const).filter(flag => flags.has(flag));
      if (outcomes.length > 1) invalid('Provide at most one of --decline, --cancel, or --return');
      const knowledge = knowledgeFromFlags();
      teamRaw = {
        op: 'team_done',
        project,
        target: expandTarget(operands[0] ?? ''),
        session_id: sessionId,
        request_id: requestId,
        ...namedPrefix,
        outcome: outcomes[0] ?? 'done',
        ...(one('role') !== undefined ? { role: one('role') } : {}),
        ...(one('result') !== undefined ? { result: one('result') } : {}),
        ...(one('evidence') !== undefined ? { evidence: one('evidence') } : {}),
        ...(one('reason') !== undefined ? { reason: one('reason') } : {}),
        ...(knowledge !== undefined ? { knowledge } : {}),
        ...(ackSeq !== undefined ? { ack_seq: ackSeq } : {}),
      };
    }
    const operation = parseOperation(teamRaw);
    process.stdout.write(JSON.stringify(await runTeamOperation(operation)) + '\n');
    return;
  }
  if (command === 'init') {
    if (!stealth && selected.kind === 'cloud') invalid('Cloud initialization requires a Git working tree');
    let proposed: RepositoryConfiguration | undefined;
    if (stealth) {
      if (!tool || !project) invalid('Stealth initialization requires --tool and --project');
      parseOperation({ op: 'create', tool, project, body: 'Validate repository defaults', prefix, request_id: randomUUID() });
      if (selected.kind === 'local' && one('actor') === undefined && !process.env.POLYLINEDB_ACTOR && !defaults?.actor) invalid('Stealth initialization requires an actor');
      proposed = selected.name !== null
        ? { version: 3, connection: selected.name, tool, project, prefix,
          ...(actor === undefined ? (defaults?.actor === undefined ? {} : { actor: defaults.actor }) : { actor }) }
        : validateRepositoryDefaults({ version: 2, data_dir: selected.kind === 'local' ? selected.directory : '', tool, project, actor: actor ?? 'local:reader', prefix });
      if (defaults && JSON.stringify(defaults) !== JSON.stringify(proposed)) {
        throw new PolylinedbError('local_defaults_conflict', 'Repository defaults already select a different context', 409);
      }
    }
    if (selected.kind === 'cloud') {
      const config_path = proposed === undefined ? undefined : writeRepositoryDefaults(proposed);
      process.stdout.write(JSON.stringify({ mode: 'cloud', connection: selected.name, url: selected.url, config_path }) + '\n');
      return;
    }
    const initialized = initializeStore({ directory: proposed?.version === 2 ? proposed.data_dir : selected.directory });
    const config_path = proposed === undefined ? undefined : writeRepositoryDefaults(proposed.version === 2
      ? { ...proposed, data_dir: dirname(initialized.database_path) } : proposed);
    process.stdout.write(JSON.stringify({ ...initialized, ...(config_path ? { config_path } : {}) }) + '\n');
    return;
  }
  const policyName = command === 'ready' || command === 'blocked' ? 'dependency_worklist' : command === 'owner-waits' ? 'dependency_owner_waits'
    : Object.hasOwn(itemAdds, command) ? 'item_add' : Object.hasOwn(itemMoves, command) ? 'item_resolve' : command === 'my_add' ? 'my_task_add' : command;
  if (selected.kind === 'local' && (command === 'import' || command === 'upgrade' || command === 'claim_keepalive' || requiresExplicitLocalActor(policyName))
    && one('actor') === undefined && !process.env.POLYLINEDB_ACTOR && !defaults?.actor) invalid('An explicit --actor, POLYLINEDB_ACTOR, or repository actor is required');
  if (command === 'report') {
    if (selected.kind !== 'local') invalid('Report requires a local store');
    if (!project || !project.trim()) invalid('Report requires a project');
    const from = integer(one('from') ?? '');
    const until = integer(one('until') ?? '');
    if (until <= from || until > Math.floor(Date.now()/1000)) invalid('Use a past window with --from before --until in Unix seconds');
    const file = one('file');
    let observations: unknown[] = [];
    if (file !== undefined) {
      const input = await readInput(file,16 * 1024 * 1024);
      let parsed: unknown;
      try { parsed = JSON.parse(input); }
      catch { invalid('Expected a JSON array of saved reports'); }
      if (!Array.isArray(parsed)) invalid('Expected a JSON array of saved reports');
      observations = parsed;
    }
    process.stdout.write(JSON.stringify(localReport({directory:selected.directory},project,from,until,observations)) + '\n');
    return;
  }
  if (command === 'upgrade') {
    if (selected.kind !== 'local') invalid('Use the documented operator procedure to upgrade D1');
    process.stdout.write(JSON.stringify(upgradeStore({ directory: selected.directory })) + '\n');
    return;
  }
  if (command === 'ui') {
    // A cloud connection already has /ui on its Worker, behind Access; the local server is for a local store only.
    if (selected.kind === 'cloud') { process.stdout.write(JSON.stringify({ mode: 'cloud', url: new URL('/ui', selected.url).href }) + '\n'); return; }
    const port = one('port') === undefined ? 7330 : integer(one('port') ?? '');
    if (port < 0 || port > 65535) invalid('--port must be from 0 through 65535');
    if (actor === undefined) invalid('Local connection requires an actor');
    openStore({ directory: selected.directory }).close();
    const server = await (await loadLocalUi()).startLocalUi({ directory: selected.directory, actor: { id: actor, kind: actorKind }, port, hostname: '127.0.0.1' });
    process.stdout.write(JSON.stringify({ mode: 'local', url: server.url, data_dir: selected.directory, actor }) + '\n');
    await new Promise<void>(stop => { for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => { void server.close().then(stop); }); });
    return;
  }
  if (selected.kind === 'local' && command === 'actor') { process.stdout.write(JSON.stringify({ actor }) + '\n'); return; }
  if (command === 'import' || command === 'export') {
    if (selected.kind === 'cloud') throw new PolylinedbError('cloud_snapshot_not_supported', 'Import and export require a local connection. Use the documented D1 migration procedure for cloud data.', 400);
    const directory = selected.directory;
    if (command === 'export' && flags.has('historical')) {
      const exported = exportHistoricalSnapshot({ directory }); const file = one('file') ?? '-'; const content = JSON.stringify(exported, null, 2) + '\n';
      if (file === '-') process.stdout.write(content);
      else { await writeFile(file, content, { flag: 'wx', mode: 0o600 }); process.stdout.write(JSON.stringify({ file, sha256: createHash('sha256').update(canonicalSnapshot(exported)).digest('hex') }) + '\n'); }
      return;
    }
    let snapshot;
    if (command === 'import') {
      const file = one('file');
      if (file === undefined) invalid('Import requires --file');
      let value: unknown;
      try { value = JSON.parse(await readInput(file, 16 * 1024 * 1024)); }
      catch (error) { if (error instanceof SyntaxError) invalid('Snapshot must contain valid JSON'); throw error; }
      snapshot = parseSnapshot(value);
    }
    const store = openStore({ directory });
    try {
      if (snapshot) process.stdout.write(JSON.stringify(store.importSnapshot(snapshot)) + '\n');
      else {
        const exported = store.exportSnapshot();
        const content = JSON.stringify(exported, null, 2) + '\n';
        const file = one('file') ?? '-';
        if (file === '-') process.stdout.write(content);
        else {
          await writeFile(file, content, { flag: 'wx', mode: 0o600 });
          process.stdout.write(JSON.stringify({ file, issues: exported.issues.length, comments: exported.comments.length, memories: exported.memories.length,
            sha256: createHash('sha256').update(canonicalSnapshot(exported)).digest('hex') }) + '\n');
        }
      }
    } finally { store.close(); }
    return;
  }
  const raw: Record<string, unknown> = { op: command };
  if (command === 'project_rename') { raw.from = operands[0]; raw.to = operands[1]; const prefix = one('prefix'); if (prefix !== undefined) raw.prefix = prefix; }
  if (command === 'my_add') {
    raw.op = 'my_task_add'; raw.title = operands[0]; raw.request_id = one('request-id') ?? randomUUID();
    raw.added_by = one('by') ?? actor;
    if (raw.added_by === undefined) invalid('my add requires --by, the name the owner sees on the task');
    for (const name of ['due', 'note']) if (one(name) !== undefined) raw[name] = one(name);
  }
  if (command === 'my_list') { raw.op = 'my_task_list'; if (flags.has('done')) raw.status = 'done'; }
  if (command.startsWith('memory_')) {
    const expandedMemory = (value: string, trackForNotFound = true) => {
      const shorthand = /^(?:m)?[1-9][0-9]*$/.test(value);
      const id = parseMemoryId(shorthand ? `${prefix}-m${value.replace(/^m/, '')}` : value);
      if (shorthand && trackForNotFound) shorthandOrigins.set(id, prefixOrigin);
      return id;
    };
    raw.project = project;
    if (flags.has('with-revision')) raw.with_revision = true;
    if (needsOperand) raw[command === 'memory_search' ? 'query' : 'id'] = command === 'memory_search' ? operands[0] : expandedMemory(operands[0]);
    if (one('body') !== undefined && one('body-file') !== undefined) invalid('Use either --body or --body-file');
    for (const key of ['title', 'body']) if (one(key) !== undefined) raw[key] = one(key);
    const file = one('body-file');
    if (file !== undefined) raw.body = await readInput(file, 16384);
    for (const key of ['limit', 'expected', 'max-bytes']) { const value = one(key); if (value !== undefined) raw[key.replace('-', '_')] = integer(value); }
    const after = one('after');
    if (after !== undefined) raw.after = expandedMemory(after, false);
    if (command === 'memory_create') { raw.prefix = prefix; raw.request_id = one('request-id') ?? randomUUID(); }
    const operation = parseOperation(raw);
    if (selected.kind === 'cloud') {
      const cloud = await loadCloudClient();
      writeOperationResult(operation,
        await executeWithPrefixOrigin(shorthandOrigins, () => cloud.createCloudClient(selected).execute(operation)), human);
    }
    else {
      if (actor === undefined) invalid('Local connection requires an actor');
      const store = openStore({ directory: selected.directory });
      try { writeOperationResult(operation,
        await executeWithPrefixOrigin(shorthandOrigins, () => executeOperation(store.db, operation, { id: actor, kind: actorKind }, { kind: 'local', database_path: join(selected.directory, 'polylinedb.sqlite') })), human); }
      finally { store.close(); }
    }
    return;
  }
  if (command.startsWith('role_')) {
    // A report and a leave name the role through the hold proof, so they take no slug and no project.
    if (command === 'role_report' || command === 'role_leave') {
      const proofText = one('hold-proof');
      if (proofText === undefined) invalid(`${command.replace('_', ' ')} requires --hold-proof`);
      if (new TextEncoder().encode(proofText ?? '').length > 1024) invalid('Hold proof exceeds 1024 UTF-8 bytes');
      let proof: unknown;
      try { proof = JSON.parse(proofText ?? ''); } catch { invalid('Hold proof must contain valid JSON'); }
      if (typeof proof === 'object' && proof !== null && !Array.isArray(proof)) {
        const record = proof as Record<string, unknown>;
        proof = Object.fromEntries((['project', 'slug', 'hold_id', 'session_id'] as const).filter(key => Object.hasOwn(record, key)).map(key => [key, record[key]]));
      }
      raw.hold_proof = proof;
    }
    else {
      raw.project = project;
      if (needsOperand) raw.slug = operands[0];
    }
    if (command === 'role_put') {
      if (one('charter') !== undefined && one('charter-file') !== undefined) invalid('Use either --charter or --charter-file');
      const charterFile = one('charter-file');
      raw.title = one('title');
      raw.charter = charterFile === undefined ? one('charter') : await readInput(charterFile, 16384);
      if (one('reports-to') !== undefined) raw.reports_to = one('reports-to');
      if (one('expected') !== undefined) raw.expected = integer(one('expected') ?? '');
    }
    if (command === 'role_hold') {
      raw.session_id = one('session-id') ?? process.env.POLYLINEDB_SESSION_ID;
      if (raw.session_id === undefined) invalid('Holding a role requires --session-id or POLYLINEDB_SESSION_ID');
      if (one('agent-label') !== undefined) raw.agent_label = one('agent-label');
      if (flags.has('replace')) raw.replace = true;
    }
    if (command === 'role_report') {
      if ((flags.get('kind') ?? []).length > 1) invalid('Duplicate flag --kind');
      raw.kind = one('kind');
      raw.text = one('text');
      if (one('waiting-on') !== undefined) raw.waiting_on = one('waiting-on');
      if (one('next-wake-at') !== undefined) raw.next_wake_at = integer(one('next-wake-at') ?? '');
    }
    if (one('reason') !== undefined) raw.reason = one('reason');
    if (command === 'role_show' && one('after') !== undefined) raw.after = one('after');
    if (command !== 'role_show' && command !== 'role_list') raw.request_id = one('request-id') ?? randomUUID();
    const operation = parseOperation(raw);
    if (selected.kind === 'cloud') {
      const cloud = await loadCloudClient();
      writeOperationResult(operation, await cloud.createCloudClient(selected).execute(operation), human);
    }
    else {
      if (actor === undefined) invalid('Local connection requires an actor');
      const store = openStore({ directory: selected.directory });
      try { writeOperationResult(operation,
        await executeOperation(store.db, operation, { id: actor, kind: actorKind }, { kind: 'local', database_path: join(selected.directory, 'polylinedb.sqlite') }), human); }
      finally { store.close(); }
    }
    return;
  }
  const expandedId = (value: string, trackForNotFound = true) => {
    const shorthand = /^[0-9]+(?:\.[0-9]+)*$/.test(value);
    const id = parseArgument(parseIssueId, shorthand ? `${prefix}-${value}` : value);
    if (shorthand && trackForNotFound) shorthandOrigins.set(id, prefixOrigin);
    return id;
  };
  if (one('observed-memory-revision') !== undefined) raw.observed_memory_revision = one('observed-memory-revision');
  if (one('view') !== undefined) raw.view = one('view');
  if (flags.has('count-only')) raw.count_only = true;
  if (command === 'search' && !raw.view && !raw.count_only) raw.with_matches = true;
  if (commentOperands) { raw.id = expandedId(operands[0]); raw.comment_id = operands[1]; }
  for (const [flag, key] of [['handle', 'handle'], ['via', 'via'], ['reply-to', 'reply_to']] as const) if (one(flag) !== undefined) raw[key] = one(flag);
  if (command === 'posts') {
    if (one('since') !== undefined) raw.since = one('since');
    if (one('min-stars') !== undefined) raw.min_stars = integer(one('min-stars') ?? '');
  }
  if (needsOperand) raw[command === 'search' ? 'query' : command === 'dependency_list' ? 'dependent_id' : command === 'claim_show' || command === 'claim_acquire' || command === 'land_order_list' || command.startsWith('resource_') ? 'issue_id' : 'id'] = command === 'search' ? operands[0] : expandedId(operands[0]);
  const proof = one('claim-proof');
  if (proof !== undefined) {
    if (new TextEncoder().encode(proof).length > 1024) invalid('Claim proof exceeds 1024 UTF-8 bytes');
    try { raw.claim_proof = JSON.parse(proof); } catch { invalid('Claim proof must contain valid JSON'); }
    const parsed = raw.claim_proof;
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      const record = parsed as Record<string, unknown>;
      raw.claim_proof = Object.fromEntries((['issue_id', 'incarnation', 'session_id', 'generation'] as const).filter(key => Object.hasOwn(record, key)).map(key => [key, record[key]]));
    }
  }
  if (command === 'claim_keepalive') {
    if (proof === undefined) invalid('Keepalive requires --claim-proof');
    const pidText = one('pid');
    if ((pidText === undefined) === (operands.length === 0)) invalid('Keepalive requires either a command after -- or --pid, not both');
    const maxDuration = one('max-duration') === undefined ? defaultMaxDurationSeconds : integer(one('max-duration') ?? '');
    if (maxDuration < 1 || maxDuration > maximumMaxDurationSeconds) invalid(`--max-duration must be from 1 through ${maximumMaxDurationSeconds} seconds`);
    const pid = pidText === undefined ? undefined : integer(pidText);
    if (pid !== undefined && pid < 1) invalid('--pid must be a positive process id');
    if (pid !== undefined && flags.has('kill-on-loss')) invalid('--kill-on-loss applies only to a command after --');
    const cloudClient = selected.kind === 'cloud' ? (await loadCloudClient()).createCloudClient(selected) : undefined;
    const execute = async (operation: Operation): Promise<OperationResult> => {
      if (cloudClient !== undefined) return cloudClient.execute(operation);
      const directory = selected.kind === 'local' ? selected.directory : '';
      const store = openStore({ directory });
      try { return await executeOperation(store.db, operation, { id: actor ?? 'local:reader', kind: actorKind }, { kind: 'local', database_path: join(directory, 'polylinedb.sqlite') }); }
      finally { store.close(); }
    };
    process.exitCode = await runKeepalive({ execute, proof: raw.claim_proof, ttl: one('ttl') === undefined ? 300 : integer(one('ttl') ?? ''), maxDurationSeconds: maxDuration,
      target: pid !== undefined ? { kind: 'pid', pid } : { kind: 'command', argv: operands }, killOnLoss: flags.has('kill-on-loss') });
    return;
  }
  if (command === 'claim_acquire') {
    raw.incarnation = one('incarnation'); raw.session_id = one('session-id') ?? process.env.POLYLINEDB_SESSION_ID;
    if (raw.session_id === undefined) invalid('Claim acquisition requires --session-id or POLYLINEDB_SESSION_ID');
    if (one('agent-label') !== undefined) raw.agent_label = one('agent-label');
    raw.request_id = one('request-id') ?? randomUUID();
  }
  if (command === 'claim_release') raw.expired_noop = true;
  if (command === 'claim_report') { raw.kind = one('kind'); raw.text = one('text'); }
  if (command === 'claim_handoff') {
    if (one('tip') !== undefined) raw.tip = one('tip');
    if (one('summary') !== undefined && one('summary-file') !== undefined) invalid('Use either --summary or --summary-file');
    const summaryFile = one('summary-file');
    const summary = summaryFile === undefined ? one('summary') : await readInput(summaryFile, 65536);
    if (summary !== undefined) raw.summary = summary;
  }
  if (command === 'claim_renew' || command === 'claim_report' || command === 'claim_release' || command === 'claim_handoff') {
    raw.request_id = one('request-id') ?? randomUUID(); const expected = one('expected-revision');
    if (expected !== undefined) raw.expected_revision = integer(expected);
  }
  const ttl = one('ttl'); if (ttl !== undefined && command !== 'claim_keepalive') raw.ttl = integer(ttl);
  if (command === 'changes' || command === 'wait') {
    const since = one('since');
    if (since === undefined) invalid(`${command === 'wait' ? 'Wait' : 'Changes'} requires --since`);
    raw.since = integer(since);
    if (command === 'wait') {
      const timeout = one('timeout');
      if (timeout === undefined) invalid('Wait requires --timeout');
      raw.timeout = integer(timeout);
    }
    if (one('incarnation') !== undefined) raw.incarnation = one('incarnation');
    if (flags.has('issue')) raw.issue_ids = flags.get('issue')?.map(value => expandedId(value, false));
    if (flags.has('kind')) raw.kinds = flags.get('kind');
    if (flags.has('head')) raw.head = true;
  }
  if (command === 'ready' || command === 'blocked') { raw.op = 'dependency_worklist'; raw.state = command; }
  const added = itemAdds[command];
  if (added !== undefined) {
    raw.op = 'item_add'; raw.id = expandedId(operands[0] ?? ''); raw.kind = added; raw.text = operands[1];
    if (flags.has('option')) raw.options = flags.get('option');
    if (one('recommended') !== undefined) raw.recommended = one('recommended');
    raw.request_id = one('request-id') ?? randomUUID();
  }
  const moved = itemMoves[command];
  if (moved !== undefined) {
    raw.op = 'item_resolve'; raw.id = expandedId(operands[0] ?? ''); raw.n = integer(operands[1] ?? ''); raw.to = moved;
    if (moved === 'answered') { raw.answer = operands[2]; if (one('note') !== undefined) raw.note = one('note'); }
    else raw.note = operands[2];
  }
  if (command === 'owner-waits') raw.op = 'dependency_owner_waits';
  if (command === 'dependency_add' || command === 'dependency_remove') {
    const dependent = one('dependent'); const blocker = one('blocker'); const expected = one('expected-revision');
    if (dependent === undefined || blocker === undefined || expected === undefined) invalid('Dependency mutation requires --dependent, --blocker and --expected-revision');
    raw.dependent_id = expandedId(dependent); raw.blocker_id = expandedId(blocker); raw.expected_revision = integer(expected);
    raw.request_id = one('request-id') ?? randomUUID();
  }
  if (command === 'land_order_add' || command === 'land_order_remove') {
    const later = one('later'); const earlier = one('earlier'); const expected = one('expected-revision');
    if (later === undefined || earlier === undefined || expected === undefined) invalid('Land-order mutation requires --later, --earlier and --expected-revision');
    raw.later_id = expandedId(later); raw.earlier_id = expandedId(earlier); raw.expected_revision = integer(expected);
    raw.request_id = one('request-id') ?? randomUUID();
  }
  if (command === 'resource_add') {
    const kind = one('kind'); const name = one('name'); const expected = one('expected-revision');
    if (kind === undefined || name === undefined || expected === undefined) invalid('Resource addition requires --kind, --name and --expected-revision');
    raw.kind = kind; raw.name = name; raw.expected_revision = integer(expected);
    raw.request_id = one('request-id') ?? randomUUID();
  }
  if (command === 'resource_update') {
    const seq = one('seq'); const expected = one('expected-revision');
    if (seq === undefined || expected === undefined) invalid('Resource update requires --seq and --expected-revision');
    raw.seq = integer(seq); raw.expected_revision = integer(expected);
    for (const [flag, key] of [['external-id', 'external_id'], ['mark', 'mark'], ['evidence', 'evidence']] as const) if (one(flag) !== undefined) raw[key] = one(flag);
    raw.request_id = one('request-id') ?? randomUUID();
  }
  if (one('resources-reason') !== undefined) raw.resources_reason = one('resources-reason');
  if (flags.has('with-land-order')) raw.with_land_order = true;
  if (flags.has('force')) raw.force = true;
  if (one('reason') !== undefined) raw.reason = one('reason');
  if (one('body') !== undefined && one('body-file') !== undefined) invalid('Use either --body or --body-file');
  const bodyFile = one('body-file');
  let body = one('body');
  if (bodyFile !== undefined) {
    body = await readInput(bodyFile, 65536);
  }
  for (const name of ['tool', 'project', 'status', 'type']) if (one(name) !== undefined) raw[name] = one(name);
  const claimed = one('claimed');
  if (claimed !== undefined) {
    if (claimed !== 'true' && claimed !== 'false') invalid('--claimed requires true or false');
    raw.claimed = claimed === 'true';
  }
  for (const name of ['parent', 'after']) {
    const value = one(name);
    // A posts cursor is a comment ID, which never expands with the prefix.
    if (value !== undefined) raw[name] = command === 'posts' ? value : expandedId(value, name === 'parent');
  }
  if ((command === 'post' || command === 'posts') && raw.project === undefined && project !== undefined) raw.project = project;
  if (command === 'create') {
    raw.prefix = prefix;
    raw.request_id = parseArgument(parseRequestId, one('request-id') ?? randomUUID());
    if (raw.tool === undefined && tool !== undefined) raw.tool = tool;
    if (raw.project === undefined && project !== undefined) raw.project = project;
    const source = one('discovered-from');
    if (source !== undefined) raw.discovered_from = expandedId(source, false);
  }
  for (const name of ['priority', 'limit', 'expected']) {
    const value = one(name);
    if (value !== undefined) raw[name] = integer(value);
  }
  if (body !== undefined) raw.body = body;
  const filtered = ['list', 'search', 'ready', 'blocked'].includes(command);
  if (flags.has('label')) raw[filtered ? 'label' : 'labels'] = filtered ? one('label') : flags.get('label');
  if (filtered && (flags.get('label')?.length ?? 0) > 1) invalid('Filter --label is a singleton');
  if (command === 'update') {
    if (flags.has('clear-labels') && flags.has('label')) invalid('Use --label or --clear-labels');
    if (flags.has('clear-labels')) raw.labels = [];
    const expectations = new Map<string, number>();
    for (const value of flags.get('expect') ?? []) {
      const match = /^([a-z]+)=([0-9]+)$/.exec(value);
      if (!match || !fields.includes(match[1]) || expectations.has(match[1])) invalid('Invalid or duplicate --expect');
      expectations.set(match[1], integer(match[2]));
    }
    const changes = fields.filter(field => Object.hasOwn(raw, field)).map(field => {
      const expected = expectations.get(field);
      if (expected === undefined) invalid(`Missing --expect ${field}=VERSION`);
      expectations.delete(field);
      return { field, value: raw[field], expected };
    });
    if (expectations.size) invalid('An expectation must match an updated field');
    for (const field of fields) delete raw[field];
    raw.changes = changes;
  }
  const operation = parseOperation(raw);
  if (selected.kind === 'cloud') {
    const cloud = await loadCloudClient();
    const client = cloud.createCloudClient(selected);
    writeOperationResult(operation,
      await executeWithPrefixOrigin(shorthandOrigins, () => withRemainingResources(operation, next => client.execute(next))), human);
    return;
  }
  if (actor === undefined) invalid('Local connection requires an actor');
  const store = openStore({ directory: selected.directory });
  try { writeOperationResult(operation,
    await executeWithPrefixOrigin(shorthandOrigins, () => withRemainingResources(operation, next => executeOperation(store.db, next, { id: actor, kind: actorKind }, { kind: 'local', database_path: join(selected.directory, 'polylinedb.sqlite') }))), human); }
  finally { store.close(); }
}
export async function runCli(argv: readonly string[]): Promise<void> {
  try { await main(argv); }
  catch (error: unknown) {
    const known = error instanceof PolylinedbError;
    const loaded = cloudClientModule;
    const authentication = loaded !== undefined && (error instanceof loaded.OAuthError || error instanceof loaded.CredentialStoreError);
    const details = known || (loaded !== undefined && error instanceof loaded.OAuthError) ? error.details : undefined;
    const reported = known || authentication
      ? { code: error.code, message: error.message, ...(details !== undefined ? { details } : {}) }
      : describeUnexpectedError(error);
    process.stderr.write(JSON.stringify({ error: reported }) + '\n');
    process.exitCode = known ? (keepaliveExitCodes[error.code] ?? { 400: 2, 404: 3, 409: 4 }[error.status] ?? 1) : 1;
  }
}
