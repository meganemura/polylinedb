// Owns the watch folder an agent keeps beside its work: which issues it watches, the store it watches them in,
// and how far it has read the change feed. `mark` accepts everything up to now, `follow` prints one report per later
// change for a host that runs a watcher beside the session, and `stop` answers the Stop event of a host that cannot.
// It reads and writes only the folder the caller names, and reaches the store through the reader the CLI hands it,
// so it knows nothing of connections, credentials, or SQL.
import { lstatSync, mkdirSync, openSync, closeSync, fsyncSync, renameSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { PolylinedbError, maximumIssueFilters, parseIssueId } from './records/index.ts';
import type { ChangeKind, ChangesResult, Operation, OperationResult } from './records/index.ts';

/** The kinds that say another writer finished, asked, answered, reported, or unblocked work. A field edit alone never wakes an agent. */
export const watchKinds: readonly ChangeKind[] = ['commented', 'status_changed', 'claim_released', 'claim_reported', 'asked', 'answered', 'became_ready'];
/** A wait names the issues one by one, so a watch holds no more issues than one wait takes. */
export const maximumWatchedIssues = maximumIssueFilters;
/** One wait call. The 60-second cap of an MCP call does not apply here, and a shorter call picks up an edited id list sooner. */
export const watchCallSeconds = 50;
/** Lines of one report, before it says how many more events there are. */
export const reportLineLimit = 20;
export const defaultStopWaitMinutes = 30;
export const maximumStopWaitMinutes = 120;
/** Continuations in a row that one watch folder may ask a host for before it lets the agent stop. */
export const continuationCap = 20;

const watchFile = 'watch.json';
const maximumBytes = 65536;
const reportBytes = 2000;
const reportTextBytes = 120;
const firstRetryMs = 1000;
const failureRetryCapMs = 60_000;
const testWindowVariable = 'PD_TEST_WATCH_WAIT_MS';

export type WatchStore = { kind: 'local'; data_dir: string } | { kind: 'cloud'; url: string };
export type WatchCursor = { incarnation: string; since: number };
/** What one watch folder holds. It names the store, never a credential, and keeps no issue text. */
export type Watch = { version: 1; store: WatchStore; connection: string | null; issue_ids: string[]; cursor: WatchCursor; continuations: number };
/** What a report says about one event. Nothing else of a feed event is reported. */
export type WatchedChange = { issue_id: string; kind: string; actor: string; report?: string };
/** Runs one operation against the selected store. The CLI owns the connection; this module owns neither. */
export type FeedReader = (operation: Operation) => Promise<OperationResult>;

export type StopHost = 'claude' | 'codex' | 'cursor' | 'antigravity';
const stopHosts: readonly StopHost[] = ['claude', 'codex', 'cursor', 'antigravity'];

function invalid(code: string, message: string, status = 400): never {
  throw new PolylinedbError(code, message, status);
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function missing(error: unknown): boolean {
  return record(error) && error.code === 'ENOENT';
}

export function parseStopHost(value: string): StopHost {
  return stopHosts.find(host => host === value) ?? invalid('invalid_input', `A stop hook host is ${stopHosts.join(', ')}`);
}

/** The folder a watch lives in, as an absolute path, so a host hook and a watcher that start elsewhere name the same one. */
export function watchDirectory(value: string): string {
  if (value === '' || value.includes('\0')) return invalid('invalid_input', 'A watch needs a folder');
  return resolve(value);
}

export function watchPath(directory: string): string {
  return join(directory, watchFile);
}

function parseCursor(value: unknown): WatchCursor {
  if (!record(value) || typeof value.incarnation !== 'string' || !/^[a-f0-9]{32}$/.test(value.incarnation)
    || typeof value.since !== 'number' || !Number.isSafeInteger(value.since) || value.since < 0) {
    return invalid('invalid_watch', 'The watch holds no feed cursor', 500);
  }
  return { incarnation: value.incarnation, since: value.since };
}

function parseStore(value: unknown): WatchStore {
  if (!record(value)) return invalid('invalid_watch', 'The watch names no store', 500);
  if (value.kind === 'local' && typeof value.data_dir === 'string') return { kind: 'local', data_dir: value.data_dir };
  if (value.kind === 'cloud' && typeof value.url === 'string') return { kind: 'cloud', url: value.url };
  return invalid('invalid_watch', 'The watch names an unsupported store', 500);
}

function parseWatch(value: unknown): Watch {
  if (!record(value) || value.version !== 1 || !Array.isArray(value.issue_ids)
    || !(value.connection === null || typeof value.connection === 'string')
    || typeof value.continuations !== 'number' || !Number.isSafeInteger(value.continuations) || value.continuations < 0) {
    return invalid('invalid_watch', 'The watch has an unsupported shape', 500);
  }
  const issue_ids = value.issue_ids.map(id => {
    try { return parseIssueId(id); } catch { return invalid('invalid_watch', 'The watch holds an invalid issue id', 500); }
  });
  if (issue_ids.length === 0 || issue_ids.length > maximumWatchedIssues) {
    return invalid('invalid_watch', `A watch holds 1 through ${maximumWatchedIssues} issues`, 500);
  }
  return { version: 1, store: parseStore(value.store), connection: value.connection, issue_ids,
    cursor: parseCursor(value.cursor), continuations: value.continuations };
}

function readText(directory: string): string | undefined {
  const path = watchPath(directory);
  let stated;
  try { stated = lstatSync(path); }
  catch (error) { if (missing(error)) return undefined; throw error; }
  if (!stated.isFile()) return invalid('watch_unsafe_path', 'The watch must be a regular file', 409);
  if (stated.size > maximumBytes) return invalid('invalid_watch', 'The watch is larger than a watch can be', 500);
  try { return new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(path)); }
  catch (error) { if (missing(error)) return undefined; return invalid('invalid_watch', 'The watch is not valid UTF-8', 500); }
}

/** The watch of one folder with the exact bytes it was read from, so a writer that ran during a wait can be told apart. */
export function readWatch(directory: string): { text: string; watch: Watch } | undefined {
  const text = readText(directory);
  if (text === undefined) return undefined;
  let parsed: unknown;
  try { parsed = JSON.parse(text); }
  catch { return invalid('invalid_watch', 'The watch is not valid JSON', 500); }
  return { text, watch: parseWatch(parsed) };
}

/** Replaces the watch in one rename, so a reader never sees half of it. The folder and the file stay private to the user. */
export function writeWatch(directory: string, watch: Watch): Watch {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const temporary = join(directory, `.${watchFile}.${randomUUID()}.tmp`);
  let descriptor: number | undefined;
  try {
    descriptor = openSync(temporary, 'wx', 0o600);
    writeFileSync(descriptor, `${JSON.stringify(watch, null, 2)}\n`, 'utf8');
    fsyncSync(descriptor);
    closeSync(descriptor);
    descriptor = undefined;
    renameSync(temporary, watchPath(directory));
  } catch (error) {
    if (descriptor !== undefined) closeSync(descriptor);
    try { unlinkSync(temporary); } catch { }
    if (error instanceof PolylinedbError) throw error;
    return invalid('watch_write_failed', 'Could not write the watch', 500);
  }
  return watch;
}

/** Writes the watch only when nothing changed it since it was read, so a `mark` that ran meanwhile keeps its cursor. */
function replaceWatch(directory: string, read: { text: string }, watch: Watch): void {
  const now = readWatch(directory);
  if (now === undefined || now.text !== read.text) return;
  writeWatch(directory, watch);
}

function sameStore(a: WatchStore, b: WatchStore): boolean {
  if (a.kind === 'local' && b.kind === 'local') return a.data_dir === b.data_dir;
  return a.kind === 'cloud' && b.kind === 'cloud' && a.url === b.url;
}

/** A watcher that reads another store than the one the watch was marked against would report changes nobody waits on. */
export function requireSameStore(watch: Watch, store: WatchStore): void {
  if (!sameStore(watch.store, store)) {
    invalid('watch_store_mismatch', 'The watch was marked against another store; select that connection or mark it again', 409);
  }
}

function page(result: OperationResult): ChangesResult {
  if ('incarnation' in result && 'changes' in result && 'next_since' in result) return result;
  return invalid('internal_error', 'The change feed returned an unexpected result shape', 500);
}

function changed(event: ChangesResult['changes'][number]): WatchedChange {
  // The feed carries the actor; an agent label is not one of its fields.
  return { issue_id: event.issue_id, kind: event.kind, actor: event.actor,
    ...(event.report === undefined ? {} : { report: event.report.text }) };
}

/** Where the feed stands now, read without its events. */
export async function feedHead(execute: FeedReader): Promise<WatchCursor> {
  const head = page(await execute({ op: 'changes', since: 0, limit: 1, head: true }));
  return { incarnation: head.incarnation, since: head.next_since };
}

/** One wait call on the watched issues. `seconds` of 0 reads one page and returns, which is how a recovered store is noticed. */
export async function feedWait(execute: FeedReader, watch: Watch, seconds: number): Promise<{ cursor: WatchCursor; events: WatchedChange[] }> {
  const answer = page(await execute({ op: 'wait', since: watch.cursor.since, incarnation: watch.cursor.incarnation,
    issue_ids: [...watch.issue_ids], kinds: [...watchKinds], timeout: seconds }));
  return { cursor: { incarnation: answer.incarnation, since: answer.next_since }, events: answer.changes.map(changed) };
}

function cut(text: string, bytes: number): string {
  const line = text.replace(/\s+/g, ' ').trim();
  const encoded = new TextEncoder().encode(line);
  if (encoded.length <= bytes) return line;
  return new TextDecoder('utf-8').decode(encoded.subarray(0, bytes)).replace(/\uFFFD$/, '') + '...';
}

/**
 * One report of a page of events: a first line the agent can read on its own, then one line per event.
 * It is bounded in lines and in bytes, because every line wakes an agent and a host truncates a long continuation reason.
 */
export function watchReport(events: readonly WatchedChange[]): string {
  const head = `pd: ${events.length} change(s) on watched issues.`;
  const lines: string[] = [];
  let shown = 0;
  for (const event of events.slice(0, reportLineLimit)) {
    const line = `${event.issue_id} ${event.kind} by ${cut(event.actor, 256)}${event.report === undefined ? '' : `: ${cut(event.report, reportTextBytes)}`}`;
    const next = [head, ...lines, line, `and ${events.length - shown - 1} more`].join('\n');
    if (new TextEncoder().encode(next).length > reportBytes) break;
    lines.push(line);
    shown += 1;
  }
  const rest = events.length - shown;
  return [head, ...lines, ...(rest > 0 ? [`and ${rest} more`] : [])].join('\n');
}

// A reason is one line that pd itself wrote. Free text from an unexpected error can carry a local path, so it never reaches the output.
function failureReason(error: unknown): string {
  if (error instanceof PolylinedbError) return `${error.code}: ${cut(error.message, 300)}`;
  const fields = record(error) ? error : {};
  if (typeof fields.code === 'string' && /^[a-z][a-z0-9_]{0,63}$/.test(fields.code) && typeof fields.message === 'string') {
    return `${fields.code}: ${cut(fields.message, 300)}`;
  }
  return 'the store did not answer';
}

// A reset store and a feed whose retention passed the cursor both refuse every later wait, so the watch takes the cursor the refusal names.
function resyncedCursor(error: unknown): WatchCursor | undefined {
  if (!(error instanceof PolylinedbError) || (error.code !== 'incarnation_mismatch' && error.code !== 'cursor_expired')) return undefined;
  try { return parseCursor(record(error.details) ? { incarnation: error.details.incarnation, since: error.details.next_since } : undefined); }
  catch { return undefined; }
}

export type MarkInput = {
  directory: string;
  issue_ids: readonly string[];
  add: readonly string[];
  remove: readonly string[];
  connection: string | null;
  store: WatchStore;
  execute: FeedReader;
};

/** The watch as a command prints it. The cursor goes in it so that a person can see how far the watcher has read. */
export type ShownWatch = { directory: string; connection: string | null; store: WatchStore; issue_ids: string[]; cursor: WatchCursor };

/**
 * Accepts the feed as it stands now for the issues the caller names, which is what the agent runs after each of its own writes.
 * Named ids replace the list, `--add` and `--remove` edit it, and neither keeps the ids already there.
 */
export async function markWatch(input: MarkInput): Promise<ShownWatch> {
  const edits = input.add.length + input.remove.length;
  if (input.issue_ids.length > 0 && edits > 0) return invalid('invalid_input', 'Name issue ids, or --add and --remove, not both');
  const current = readWatch(input.directory);
  const kept = current?.watch.issue_ids ?? [];
  if (input.issue_ids.length === 0 && edits === 0 && kept.length === 0) return invalid('invalid_input', 'Name at least one issue to watch');
  const dropped = new Set(input.remove);
  const issue_ids = [...new Set(input.issue_ids.length > 0 ? input.issue_ids : [...kept, ...input.add])].filter(id => !dropped.has(id));
  if (issue_ids.length === 0) return invalid('invalid_input', 'A watch names at least one issue; delete the folder to stop watching');
  if (issue_ids.length > maximumWatchedIssues) {
    return invalid('watch_full', `A watch holds at most ${maximumWatchedIssues} issues, the limit of one wait`, 409);
  }
  // The cursor is the feed as it is now, so everything this agent has written is already seen.
  const cursor = await feedHead(input.execute);
  const watch = writeWatch(input.directory, { version: 1, store: input.store, connection: input.connection, issue_ids, cursor,
    continuations: current?.watch.continuations ?? 0 });
  return { directory: input.directory, connection: watch.connection, store: watch.store, issue_ids: watch.issue_ids, cursor: watch.cursor };
}

/** `stopping` ends the loop at the next round. The command itself exits on a signal, because a wait in flight would hold it open. */
export type FollowInput = { directory: string; store: WatchStore; execute: FeedReader; out: (text: string) => void; stopping?: AbortSignal };

/**
 * Prints one report each time a watched issue changes, and keeps running until the host stops it.
 * It re-reads the watch every round, so `mark` moves the cursor and edits the id list without a restart.
 */
export async function followWatch(input: FollowInput): Promise<void> {
  let failure: string | null = null;
  let retryMs = firstRetryMs;
  while (!(input.stopping?.aborted ?? false)) {
    const read = readWatch(input.directory);
    if (read === undefined) return invalid('watch_not_marked', 'That folder holds no watch. Run pd watch mark for it first');
    requireSameStore(read.watch, input.store);
    let answer: { cursor: WatchCursor; events: WatchedChange[] };
    try {
      // After a failure the next call reads one page and returns, so a store that came back is reported at once.
      answer = await feedWait(input.execute, read.watch, failure === null ? watchCallSeconds : 0);
    } catch (error) {
      const reason = failureReason(error);
      if (reason !== failure) input.out(`pd failed: ${reason}\n`);
      failure = reason;
      const resynced = resyncedCursor(error);
      if (resynced !== undefined) replaceWatch(input.directory, read, { ...read.watch, cursor: resynced });
      try { await delay(retryMs, undefined, { signal: input.stopping }); } catch { return; }
      retryMs = Math.min(retryMs * 2, failureRetryCapMs);
      continue;
    }
    if (failure !== null) {
      failure = null;
      retryMs = firstRetryMs;
      input.out('pd works again.\n');
    }
    if (answer.events.length === 0) continue;
    // A `mark` that ran while the wait was open accepted a later cursor, so this page may hold what the agent itself wrote.
    const now = readWatch(input.directory);
    if (now === undefined || now.text !== read.text) continue;
    writeWatch(input.directory, { ...now.watch, cursor: answer.cursor });
    input.out(`${watchReport(answer.events)}\n`);
  }
}

/** How long one stop answer may wait. The tests shorten the window; nothing else reads the variable. */
export function stopWaitWindowMs(environment: NodeJS.ProcessEnv, waitMinutes = defaultStopWaitMinutes): number {
  const value = environment[testWindowVariable];
  if (value !== undefined && /^[0-9]{1,9}$/.test(value)) return Number(value);
  return waitMinutes * 60 * 1000;
}

/** The answer each host reads as "keep going". Every host reads an empty object as "let the agent stop". */
export function continuationAnswer(host: StopHost, reason: string): Record<string, unknown> {
  switch (host) {
    // Claude Code and Codex read a blocked stop decision, and Codex turns the reason into the next prompt.
    case 'claude': case 'codex': return { decision: 'block', reason };
    // Cursor submits the follow-up message as the next user message.
    case 'cursor': return { followup_message: reason };
    // Antigravity re-enters the execution loop and injects the reason as a system message.
    case 'antigravity': return { decision: 'continue', reason };
    default: {
      const exhaustive: never = host;
      return exhaustive;
    }
  }
}

/** True when the host says this stop is already the result of an earlier stop hook. */
export function alreadyContinuing(host: StopHost, event: Record<string, unknown>): boolean {
  if (host === 'antigravity') return event.continuationActive === true;
  if (host === 'cursor') return typeof event.loop_count === 'number' && event.loop_count > 0;
  return event.stop_hook_active === true;
}

export type StopInput = {
  host: StopHost;
  event: string;
  directory: string;
  waitMinutes: number;
  execute: FeedReader;
  environment?: NodeJS.ProcessEnv;
};

function interrupted(stopping: AbortSignal): Promise<undefined> {
  return new Promise(answer => {
    if (stopping.aborted) { answer(undefined); return; }
    stopping.addEventListener('abort', () => { answer(undefined); }, { once: true });
  });
}

async function waitForEvents(input: StopInput, watch: Watch, stopping: AbortSignal): Promise<{ cursor: WatchCursor; events: WatchedChange[] } | undefined> {
  const deadline = Date.now() + stopWaitWindowMs(input.environment ?? process.env, input.waitMinutes);
  let cursor = watch.cursor;
  while (!stopping.aborted) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) return undefined;
    const seconds = Math.min(watchCallSeconds, Math.ceil(remaining / 1000));
    const answer = await feedWait(input.execute, { ...watch, cursor }, seconds);
    if (answer.events.length > 0) return answer;
    cursor = answer.cursor;
  }
  return undefined;
}

/**
 * Answers a host's Stop event for a host that cannot run a watcher beside the session.
 * It allows the stop when the folder holds no watch, when the continuation cap is reached, on any failure, and on an interrupt,
 * and asks the host to keep going only for events another writer committed after the last `mark`.
 */
export async function stopWatch(input: StopInput): Promise<Record<string, unknown>> {
  const allow: Record<string, unknown> = {};
  let event: unknown;
  try { event = JSON.parse(input.event); } catch { return allow; }
  if (!record(event)) return allow;
  const read = readWatch(input.directory);
  if (read === undefined) return allow;
  if (alreadyContinuing(input.host, event) && read.watch.continuations >= continuationCap) {
    replaceWatch(input.directory, read, { ...read.watch, continuations: 0 });
    return allow;
  }
  const stopping = new AbortController();
  const interrupt = () => { stopping.abort(); };
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, interrupt);
  // The wait keeps its own failure, so an interrupt that wins the race leaves no rejection behind.
  const waiting = waitForEvents(input, read.watch, stopping.signal).catch(() => undefined);
  let answer: { cursor: WatchCursor; events: WatchedChange[] } | undefined;
  try { answer = await Promise.race([waiting, interrupted(stopping.signal)]); }
  finally { for (const signal of ['SIGINT', 'SIGTERM'] as const) process.removeListener(signal, interrupt); }
  if (answer === undefined || answer.events.length === 0 || stopping.signal.aborted) {
    replaceWatch(input.directory, read, { ...read.watch, continuations: 0 });
    return allow;
  }
  // The cursor moves with the report, so the same events do not hold the next turn open as well.
  replaceWatch(input.directory, read, { ...read.watch, cursor: answer.cursor, continuations: read.watch.continuations + 1 });
  return continuationAnswer(input.host, watchReport(answer.events));
}
