// Runs one operation on a local store and ends its own process with SIGKILL right before or right after the write batch.
import { openStore } from '../../src/local-store/index.ts';
import { executeOperation, parseOperation } from '../../src/records/index.ts';

const [directory, moment, operation] = process.argv.slice(2) as [string, 'before' | 'after', string];
const store = openStore({ directory });
await executeOperation({ reads: store.db.reads, async batch(statements) {
  const writes = statements.some(({ sql }) => /INSERT INTO change_writer/.test(sql));
  if (writes && moment === 'before') process.kill(process.pid, 'SIGKILL');
  const answer = await store.db.batch(statements);
  if (writes) process.kill(process.pid, 'SIGKILL');
  return answer;
} }, parseOperation(JSON.parse(operation)), 'local:operator');
