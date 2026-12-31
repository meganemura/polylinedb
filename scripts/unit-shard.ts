import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

// Keep the longest suites on opposite runners even when files are added.
// The first runner also runs the scenarios.
const first = new Set(['cli-cloud', 'd1-cutover', 'd1-restored-addition', 'team-mcp-worker']);
const second = new Set(['cli-keepalive', 'cli', 'team-coordination', 'worker']);

export function unitShard(file: string) {
  const name = file.slice('test/'.length, -'.test.ts'.length);
  if (first.has(name)) return 1;
  if (second.has(name)) return 2;
  // Stable parity keeps unrelated tests in place when a file is added.
  let parity = 0;
  for (const char of name) parity ^= char.charCodeAt(0) & 1;
  return parity + 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , shard, ...files] = process.argv;
  const selected = files.filter(file => String(unitShard(file)) === shard);
  if (!selected.length) throw Error('Empty unit shard');
  const result = spawnSync(process.execPath,
    ['--import', './scripts/test-node-runtime.mjs', '--test', ...selected], { stdio: 'inherit' });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
}
