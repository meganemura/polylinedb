// Exercises the watch folder and the follower's reports against a real SQLite store and a real second writer.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import {
  followWatch, maximumWatchedIssues, readWatch, reportLineLimit, watchCallSeconds, watchKinds, watchPath, watchReport, writeWatch,
} from '../src/cli-watch.ts';
import type { FeedReader, Watch } from '../src/cli-watch.ts';

const executable = fileURLToPath(new URL('../src/cli.ts', import.meta.url));
type JsonObject = Record<string, unknown>;
type Place = { home: string; cwd: string; store: string; watch: string };

function isRecord(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function environment(place: Place, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: place.home, XDG_CONFIG_HOME: join(place.home, 'config') };
  for (const name of ['POLYLINEDB_ACTOR', 'POLYLINEDB_ACTOR_KIND', 'POLYLINEDB_DATA_DIR', 'POLYLINEDB_CONNECTION', 'PD_TEST_WATCH_WAIT_MS']) delete env[name];
  Object.assign(env, extra);
  return env;
}

function run(place: Place, args: string[], options: { input?: string; status?: number; env?: Record<string, string>; cwd?: string } = {}): unknown {
  const result = spawnSync(process.execPath, [executable, ...args], {
    cwd: options.cwd ?? place.cwd, env: environment(place, options.env), encoding: 'utf8', input: options.input ?? '',
  });
  assert.equal(result.status, options.status ?? 0, `${result.stderr}${result.stdout}`);
  if (result.status === 0) assert.equal(result.stderr, '');
  return JSON.parse(result.status === 0 ? result.stdout : result.stderr);
}

function errorCode(value: unknown): unknown {
  return isRecord(value) && isRecord(value.error) ? value.error.code : undefined;
}

function git(cwd: string, args: string[]): void {
  const result = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
}

function fixture(t: { after(callback: () => void): void }, issues = 1): Place {
  const root = mkdtempSync(join(tmpdir(), 'pd-watch-'));
  const place: Place = { home: join(root, 'home'), cwd: join(root, 'work'), store: join(root, 'store'), watch: join(root, 'work', '.pd-watch', 'review') };
  mkdirSync(place.home);
  mkdirSync(place.cwd);
  git(place.cwd, ['init', '--quiet']);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  run(place, ['init', '--stealth', '--data-dir', place.store, '--tool', 'test', '--project', 'demo', '--actor', 'local:test']);
  for (let index = 0; index < issues; index++) run(place, ['create', '--body', `issue ${index + 1}`]);
  return place;
}

/** A running `pd watch follow`, with its printed lines as they arrive. */
type Follower = { lines: () => string[]; printed(pattern: RegExp, within?: number): Promise<string>; quiet(ms: number): Promise<void>; stop(): Promise<number | null> };

function follow(t: { after(callback: () => void): void }, place: Place, folder = place.watch, extra: Record<string, string> = {}): Follower {
  const child = spawn(process.execPath, [executable, 'watch', 'follow', folder], {
    cwd: place.cwd, env: environment(place, extra), stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  let error = '';
  let status: number | null = null;
  child.stdout.setEncoding('utf8').on('data', chunk => { out += chunk; });
  child.stderr.setEncoding('utf8').on('data', chunk => { error += chunk; });
  const ended = new Promise<number | null>(resolve => { child.on('close', code => { status = code; resolve(code); }); });
  t.after(() => { child.kill('SIGKILL'); });
  const lines = () => out.split('\n').filter(line => line !== '');
  return {
    lines,
    async printed(pattern, within = 20_000) {
      const deadline = Date.now() + within;
      for (;;) {
        const found = lines().find(line => pattern.test(line));
        if (found !== undefined) return found;
        assert.ok(Date.now() < deadline, `the follower never printed ${pattern}; it printed ${JSON.stringify(out)}${error}`);
        assert.equal(status, null, `the follower exited with ${status}: ${error}`);
        await delay(100);
      }
    },
    async quiet(ms) {
      const before = lines().length;
      await delay(ms);
      assert.deepEqual(lines().slice(before), [], 'the follower printed a report it had nothing to report');
    },
    async stop() {
      child.kill('SIGTERM');
      const code = await ended;
      assert.equal(error, '', 'the follower writes nothing to standard error');
      return code;
    },
  };
}

test('mark writes one private watch per folder, takes the feed as seen, and edits its issues', t => {
  const place = fixture(t, 3);
  const marked = run(place, ['watch', 'mark', '.pd-watch/review', '1', 'pd-2']);
  assert.ok(isRecord(marked));
  assert.equal(marked.directory, place.watch);
  assert.deepEqual(marked.issue_ids, ['pd-1', 'pd-2']);
  assert.deepEqual(marked.store, { kind: 'local', data_dir: place.store });
  assert.equal(marked.connection, null);
  // Three issues were created, so the cursor the mark took is the feed head.
  assert.deepEqual(isRecord(marked.cursor) ? marked.cursor.since : undefined, 3);
  assert.equal(statSync(watchPath(place.watch)).mode & 0o777, 0o600);
  assert.equal(statSync(place.watch).mode & 0o777, 0o700);
  const stored = readWatch(place.watch);
  assert.deepEqual(stored?.watch.issue_ids, ['pd-1', 'pd-2']);

  // A second folder keeps its own watch, and a mark with no id keeps the ids it holds while it moves the cursor.
  assert.deepEqual((run(place, ['watch', 'mark', '.pd-watch/other', 'pd-3']) as JsonObject).issue_ids, ['pd-3']);
  run(place, ['comment', 'pd-3', '--body', 'a change the cursor passes']);
  const again = run(place, ['watch', 'mark', '.pd-watch/review']);
  assert.ok(isRecord(again));
  assert.deepEqual(again.issue_ids, ['pd-1', 'pd-2']);
  assert.deepEqual(isRecord(again.cursor) ? again.cursor.since : undefined, 4);

  assert.deepEqual((run(place, ['watch', 'mark', '.pd-watch/review', '--add', '3']) as JsonObject).issue_ids, ['pd-1', 'pd-2', 'pd-3']);
  assert.deepEqual((run(place, ['watch', 'mark', '.pd-watch/review', '--add', 'pd-3']) as JsonObject).issue_ids, ['pd-1', 'pd-2', 'pd-3']);
  assert.deepEqual((run(place, ['watch', 'mark', '.pd-watch/review', '--remove', 'pd-1', '--remove', 'pd-2']) as JsonObject).issue_ids, ['pd-3']);
  assert.deepEqual((run(place, ['watch', 'mark', '.pd-watch/review', 'pd-1']) as JsonObject).issue_ids, ['pd-1']);
});

test('mark refuses an invalid id, more issues than one wait takes, and conflicting arguments', t => {
  const place = fixture(t);
  const many = Array.from({ length: maximumWatchedIssues }, (_, index) => `pd-${index + 1}`);
  assert.equal(maximumWatchedIssues, 50);
  assert.deepEqual((run(place, ['watch', 'mark', place.watch, ...many]) as JsonObject).issue_ids, many);
  assert.equal(errorCode(run(place, ['watch', 'mark', place.watch, '--add', `pd-${maximumWatchedIssues + 1}`], { status: 4 })), 'watch_full');
  assert.equal(errorCode(run(place, ['watch', 'mark', place.watch, ...many, 'pd-51'], { status: 4 })), 'watch_full');
  for (const bad of ['PD-1', 'pd', 'pd-0', 'not an id']) {
    assert.equal(errorCode(run(place, ['watch', 'mark', place.watch, bad], { status: 2 })), 'invalid_input', bad);
  }
  assert.equal(errorCode(run(place, ['watch', 'mark'], { status: 2 })), 'invalid_input');
  assert.equal(errorCode(run(place, ['watch', 'mark', place.watch, 'pd-1', '--add', 'pd-2'], { status: 2 })), 'invalid_input');
  // A folder with no watch has nothing to keep and nothing to edit, and a watch that loses its last issue is refused.
  assert.equal(errorCode(run(place, ['watch', 'mark', join(place.cwd, 'empty')], { status: 2 })), 'invalid_input');
  assert.equal(errorCode(run(place, ['watch', 'mark', join(place.cwd, 'empty'), '--remove', 'pd-1'], { status: 2 })), 'invalid_input');
  run(place, ['watch', 'mark', join(place.cwd, 'one'), 'pd-1']);
  assert.equal(errorCode(run(place, ['watch', 'mark', join(place.cwd, 'one'), '--remove', 'pd-1'], { status: 2 })), 'invalid_input');
  assert.equal(errorCode(run(place, ['watch', 'follow', place.watch, 'pd-1'], { status: 2 })), 'invalid_input');
  assert.equal(errorCode(run(place, ['watch', 'follow', join(place.cwd, 'nothing')], { status: 2 })), 'watch_not_marked');
});

test('follow reports another writer\'s change once, and nothing the agent wrote before its mark', async t => {
  const place = fixture(t, 2);
  // The turn's own write lands before the mark, so the cursor already covers it.
  run(place, ['comment', 'pd-1', '--body', 'what this session just did']);
  run(place, ['watch', 'mark', place.watch, 'pd-1']);
  const watcher = follow(t, place);
  await delay(1500);
  run(place, ['claim', 'show', 'pd-1']);
  run(place, ['comment', 'pd-1', '--body', 'handing this back', '--actor', 'local:other']);
  assert.equal(await watcher.printed(/^pd-1 commented by local:other$/), 'pd-1 commented by local:other');
  assert.deepEqual(watcher.lines(), ['pd: 1 change(s) on watched issues.', 'pd-1 commented by local:other']);
  // The cursor moved with the report, so the same event is not reported again.
  assert.equal(readWatch(place.watch)?.watch.cursor.since, 4);

  // A change on an issue this folder does not watch is not a change for this agent.
  run(place, ['comment', 'pd-2', '--body', 'an issue nobody here watches', '--actor', 'local:other']);
  await watcher.quiet(3000);
  assert.equal(await watcher.stop(), 0);
});

test('follow drops the page a mark accepted while the wait was open', async () => {
  const root = mkdtempSync(join(tmpdir(), 'pd-watch-guard-'));
  try {
    const folder = join(root, 'review');
    const watch: Watch = { version: 1, store: { kind: 'local', data_dir: join(root, 'store') }, connection: null,
      issue_ids: ['pd-1'], cursor: { incarnation: 'a'.repeat(32), since: 1 } };
    writeWatch(folder, watch);
    const printed: string[] = [];
    const stopping = new AbortController();
    let waits = 0;
    // The first wait answers with an event, and a mark lands while it is open; the second answers with nothing and ends the follower.
    const execute: FeedReader = async operation => {
      assert.equal(operation.op, 'wait');
      waits += 1;
      if (waits === 1) {
        writeWatch(folder, { ...watch, cursor: { incarnation: 'a'.repeat(32), since: 2 } });
        return { incarnation: 'a'.repeat(32), next_since: 2, changes: [{ seq: 2, incarnation: 'a'.repeat(32), issue_id: 'pd-1', kind: 'commented', fields: [], occurred_at: 1, actor: 'local:test' }] };
      }
      stopping.abort();
      return { incarnation: 'a'.repeat(32), next_since: 2, changes: [] };
    };
    await followWatch({ directory: folder, store: watch.store, execute, out: text => { printed.push(text); }, stopping: stopping.signal });
    assert.deepEqual(printed, []);
    assert.equal(waits, 2);
    // The mark's cursor stands: the dropped page never wrote one of its own.
    assert.equal(readWatch(folder)?.watch.cursor.since, 2);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('follow says once that pd failed, and says when it works again', async t => {
  const place = fixture(t);
  run(place, ['watch', 'mark', place.watch, 'pd-1']);
  // Only the database moves: the repository still names its data directory, as it would while a store is restored.
  const database = join(place.store, 'polylinedb.sqlite');
  const away = `${database}.away`;
  renameSync(database, away);
  const watcher = follow(t, place);
  await watcher.printed(/^pd failed: uninitialized_store: /);
  await delay(1500);
  // The reason is printed once, however many reads fail.
  assert.deepEqual(watcher.lines().filter(line => line.startsWith('pd failed:')).length, 1);
  renameSync(away, database);
  await watcher.printed(/^pd works again\.$/);
  run(place, ['comment', 'pd-1', '--body', 'the store answers again', '--actor', 'local:other']);
  await watcher.printed(/^pd-1 commented by local:other$/);
  assert.equal(await watcher.stop(), 0);
});

test('follow refuses a watch marked against another store, and a watch that is not a regular file', t => {
  const place = fixture(t);
  run(place, ['watch', 'mark', place.watch, 'pd-1']);
  const other = join(place.store, '..', 'other-store');
  run(place, ['init', '--data-dir', other], { cwd: place.home });
  assert.equal(errorCode(run(place, ['watch', 'follow', place.watch, '--data-dir', other], { status: 4 })), 'watch_store_mismatch');
  const elsewhere = join(place.cwd, 'elsewhere.json');
  writeFileSync(elsewhere, '{"keep":true}\n');
  const linked = join(place.cwd, 'linked');
  mkdirSync(linked);
  symlinkSync(elsewhere, watchPath(linked));
  assert.equal(errorCode(run(place, ['watch', 'follow', linked], { status: 4 })), 'watch_unsafe_path');
  assert.equal(readFileSync(elsewhere, 'utf8'), '{"keep":true}\n');
});

test('a watcher waits on the kinds that say another writer finished, in calls one wait takes', () => {
  assert.equal(watchCallSeconds, 50);
  assert.deepEqual([...watchKinds], ['commented', 'status_changed', 'claim_released', 'claim_reported', 'asked', 'answered', 'became_ready']);
});

test('a report names each event in one line and stays inside the host limit', () => {
  assert.equal(watchReport([{ issue_id: 'pd-7', kind: 'claim_reported', actor: 'local:codex', report: 'wrangler d1 execute fails: no such table' }]),
    'pd: 1 change(s) on watched issues.\npd-7 claim_reported by local:codex: wrangler d1 execute fails: no such table');
  const many = watchReport(Array.from({ length: 50 }, (_, index) => ({
    issue_id: `pd-${index + 1}`, kind: 'commented', actor: 'local:agent-with-a-long-name', report: 'x'.repeat(400),
  })));
  assert.ok(new TextEncoder().encode(many).length <= 2000, `the report is ${new TextEncoder().encode(many).length} bytes`);
  assert.match(many, /^pd: 50 change\(s\) on watched issues\.$/m);
  assert.match(many, /\nand \d+ more$/);
  // A long report line is cut, never dropped, and the issue it belongs to is still named.
  assert.match(many, /^pd-1 commented by local:agent-with-a-long-name: x+\.\.\.$/m);
  const short = watchReport(Array.from({ length: reportLineLimit + 5 }, (_, index) => ({ issue_id: `pd-${index + 1}`, kind: 'became_ready', actor: 'a' })));
  assert.equal(short.split('\n').length, reportLineLimit + 2);
  assert.match(short, /\nand 5 more$/);
});
