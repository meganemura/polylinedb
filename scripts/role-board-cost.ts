// Measures one team board read on a store that is mostly not role work: how many SQL reads role_list runs, how many
// rows those reads return, how many bytes the answer is, and how long it takes. docs/performance.md records the numbers.
// It writes only into a temporary directory and reads no real store.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { initializeStore, openStore } from '../src/local-store/index.ts';
import { executeOperation, parseOperation, roleLabel } from '../src/records/index.ts';
import type { SqlExecutor } from '../src/records/persistence/persistence.ts';

const actor = { id: 'access:owner', kind: 'human' } as const;
const agent = { id: 'service:holder', kind: 'agent' } as const;

/** Passes every read and write through and counts the reads, because a board must not grow a read per issue. */
function counted(db: SqlExecutor): { db: SqlExecutor; reads: number; rows: number; reset(): void } {
  const meter = {
    reads: 0, rows: 0,
    reset() { meter.reads = 0; meter.rows = 0; },
    db: {
      reads: { async all(query: Parameters<SqlExecutor['reads']['all']>[0], ...params: unknown[]) {
        meter.reads += 1;
        const rows = await db.reads.all(query, ...(params as []));
        meter.rows += rows.length;
        return rows;
      } },
      batch: (statements: Parameters<SqlExecutor['batch']>[0]) => db.batch(statements),
    } as SqlExecutor,
  };
  return meter;
}

export type BoardCost = { issues: number; claims: number; roles: number; roleOwned: number; reads: number; rows: number; bytes: number; milliseconds: number[] };

export async function measureBoard(options: { issues: number; roles: number; roleOwned: number; rounds: number; directory: string }): Promise<BoardCost> {
  const location = { directory: join(options.directory, 'store') };
  initializeStore(location);
  const store = openStore(location);
  try {
    const project = 'bench';
    const meter = counted(store.db);
    const run = (value: unknown, who: typeof actor | typeof agent = actor) => executeOperation(store.db, parseOperation(value), who);
    for (let index = 0; index < options.roles; index++) {
      await run({ op: 'role_put', project, slug: `role-${index}`, title: `Role ${index}`, charter: 'A standing goal for the measurement.', request_id: crypto.randomUUID() });
      const session_id = crypto.randomUUID();
      const held = await run({ op: 'role_hold', project, slug: `role-${index}`, session_id, agent_label: `agent-${index}`, request_id: crypto.randomUUID() });
      if (!('hold' in held)) throw new Error('role_hold returned no hold');
      await run({ op: 'role_report', hold_proof: { project, slug: `role-${index}`, hold_id: held.hold.hold_id, session_id },
        kind: index % 3 === 0 ? 'waiting' : 'working', text: `Round ${index} of the measurement`, ...(index % 3 === 0 ? { waiting_on: `role-${(index + 1) % options.roles}` } : {}),
        request_id: crypto.randomUUID() });
    }
    // Most issues carry no role label, so the board must not read them. The first roleOwned issues belong to a role, and every issue is claimed.
    let claims = 0;
    const incarnation = await (async () => {
      const shown = await run({ op: 'claim_show', issue_id: 'bench-1' }).catch(() => null);
      return shown !== null && 'claim' in shown ? shown.claim.store_incarnation : null;
    })();
    for (let index = 0; index < options.issues; index++) {
      const owned = index < options.roleOwned;
      const created = await run({ op: 'create', prefix: 'bench', request_id: crypto.randomUUID(), tool: 'bench', project,
        body: `Measurement issue ${index}`, labels: owned ? ['ready', roleLabel(`role-${index % options.roles}`)] : ['ready'] });
      if (!('issue' in created)) throw new Error('create returned no issue');
      const shown = await run({ op: 'claim_show', issue_id: created.issue.id });
      if (!('claim' in shown)) throw new Error('claim_show returned no claim');
      const session_id = crypto.randomUUID();
      const acquired = await run({ op: 'claim_acquire', issue_id: created.issue.id, incarnation: incarnation ?? shown.claim.store_incarnation,
        session_id, agent_label: `agent-${index % options.roles}`, request_id: crypto.randomUUID() }, agent);
      if (!('claim_receipt' in acquired)) throw new Error('claim_acquire returned no receipt');
      claims += 1;
      await run({ op: 'claim_report', claim_proof: { issue_id: created.issue.id, incarnation: acquired.claim_receipt.incarnation, session_id, generation: acquired.claim_receipt.generation },
        kind: index % 7 === 0 ? 'error' : 'working', text: `Report for issue ${index}`, request_id: crypto.randomUUID() }, agent);
    }

    let bytes = 0;
    const milliseconds: number[] = [];
    let reads = 0;
    let rows = 0;
    for (let round = 0; round < options.rounds; round++) {
      meter.reset();
      const started = performance.now();
      const result = await executeOperation(meter.db, parseOperation({ op: 'role_list', project }), actor);
      milliseconds.push(performance.now() - started);
      if (!('team' in result)) throw new Error('role_list returned no team');
      bytes = new TextEncoder().encode(JSON.stringify(result)).length;
      reads = meter.reads;
      rows = meter.rows;
      if (result.team.roles.length !== options.roles) throw new Error(`the board showed ${result.team.roles.length} of ${options.roles} roles`);
    }
    return { issues: options.issues, claims, roles: options.roles, roleOwned: options.roleOwned, reads, rows, bytes, milliseconds };
  } finally { store.close(); }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const issues = Number(process.argv[2] ?? 2000);
  const roleOwned = Math.min(issues, Number(process.argv[3] ?? 40));
  const directory = mkdtempSync(join(tmpdir(), 'pd-role-cost-'));
  try {
    const cost = await measureBoard({ issues, roles: 8, roleOwned, rounds: 5, directory });
    const sorted = [...cost.milliseconds].sort((a, b) => a - b);
    process.stdout.write(`${JSON.stringify({ ...cost,
      medianMs: Number((sorted[Math.floor(sorted.length / 2)] ?? 0).toFixed(2)),
      minMs: Number((sorted[0] ?? 0).toFixed(2)), maxMs: Number((sorted.at(-1) ?? 0).toFixed(2)),
      milliseconds: cost.milliseconds.map(value => Number(value.toFixed(2))) }, null, 2)}\n`);
  } finally { rmSync(directory, { recursive: true, force: true }); }
}
