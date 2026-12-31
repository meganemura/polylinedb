// An operator may enable public repository refreshes. Never forward a caller's credentials.
import type { SqlExecutor } from '../records/persistence/persistence.ts';

export async function refreshPublicPull(db: Pick<SqlExecutor,'batch'>, repositories: string, request = fetch, now = Date.now()) {
  const allowed = repositories.toLowerCase().split(',').map(value=>value.trim())
    .filter(value=>/^[a-z0-9][a-z0-9-]*\/[a-z0-9_.-]+$/.test(value) && !/\/\.{1,2}$/.test(value));
  if (!allowed.length) return;
  const retry = now + 3600_000;
  const [reservation] = await db.batch([{
    sql: `UPDATE board_pulls SET next_check=? WHERE rowid=(
      SELECT rowid FROM board_pulls WHERE next_check<=?
      AND repository IN (SELECT value FROM json_each(?)) AND state IS NOT 'merged'
      ORDER BY next_check,registered_at LIMIT 1
    ) RETURNING project,repository,number`,
    params:[retry,now,JSON.stringify(allowed)],
  }]);
  const row = reservation.rows[0];
  if (!row) return;
  const repo = String(row.repository), number = Number(row.number);
  if (!allowed.includes(repo) || !Number.isSafeInteger(number) || number<1) return;
  let state: string;
  const failure = (reason:string,status?:number) => {
    const event={event:'public_pull_refresh_failed',repository:repo,number,reason,status,retry};
    console.warn(event);
    return event;
  };
  let stage='network';
  try {
    const response = await request(`https://api.github.com/repos/${repo}/pulls/${number}`,{
      headers:{Accept:'application/vnd.github+json','User-Agent':'polylinedb-board'},redirect:'manual',
      signal:AbortSignal.timeout(8000),
    });
    if (!response.ok) return failure('http',response.status);
    stage='invalid_response';
    const pull = await response.json() as {number:number;state:string;merged:boolean;draft:boolean};
    if (pull.number!==number || !['open','closed'].includes(pull.state) ||
        typeof pull.merged!=='boolean' || typeof pull.draft!=='boolean') return failure(stage);
    state = pull.merged ? 'merged' : pull.state==='closed' ? 'closed' : pull.draft ? 'draft' : 'open';
  } catch { return failure(stage); }
  await db.batch([{
    sql:'UPDATE board_pulls SET state=?,checked_at=?,next_check=? WHERE project=? AND repository=? AND number=? AND next_check=?',
    params:[state,now,now+(state==='closed'?86400_000:900_000),String(row.project),repo,number,retry],
  }]);
}
