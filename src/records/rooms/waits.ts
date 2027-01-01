// How long addressed requests waited for a first read, over the whole project.
// Show missing observations beside each median to expose incomplete samples.
import type { SqlExecutor } from '../store/sql.ts';

const day = 86_400_000;
type Delivery = { sent: number; read: number | null; start: number | null; role: string | null };

function medianSeconds(waits: number[]) {
  waits.sort((a,b) => a-b);
  const middle = waits.length >> 1;
  const median = waits.length ? waits.length % 2 ? waits[middle] : (waits[middle-1]+waits[middle])/2 : null;
  return median === null ? null : Math.floor(median/1000);
}

function measure(rows: Delivery[], enabled: boolean) {
  const reads = rows.flatMap(({sent,read}) => read === null ? [] : [Math.max(0,read-sent)]);
  const counts = {requests:rows.length,unread:rows.length-reads.length,median_first_read_seconds:medianSeconds(reads)};
  if (!enabled) return counts;
  const starts = rows.flatMap(({sent,start}) => start === null ? [] : [Math.max(0,start-sent)]);
  return {...counts,recorded_starts:starts.length,missing_starts:rows.length-starts.length,
    median_first_start_seconds:medianSeconds(starts)};
}

export async function requestWaits(db: Pick<SqlExecutor,'batch'>, project: string, now = Date.now()) {
  // A member of several roles counts once, in the role it joined first. A null
  // state is a request that its sender withdrew.
  const [table] = await db.batch([{sql:"SELECT 1 FROM sqlite_schema WHERE type='table' AND name='room_first_starts'",params:[]}]);
  const enabled = table.rows.length > 0;
  const [result] = await db.batch([{
    sql:`SELECT m.sent_at AS sent,d.read_at AS read,
        ${enabled ? 's.started_at' : 'NULL'} AS start,
        (SELECT b.role FROM board_members b WHERE b.project=m.project AND b.agent=d.reader ORDER BY b.joined,b.role LIMIT 1) AS role
      FROM room_messages m JOIN room_delivery d ON d.message=m.id
      ${enabled ? 'LEFT JOIN room_first_starts s ON s.message=d.message AND s.reader=d.reader' : ''}
      WHERE m.project=? AND m.kind='request' AND d.addressed=1 AND d.state IS NOT NULL AND m.sent_at>=? AND m.sent_at<=?`,
    params:[project,now-2*day,now],
  }]);
  const rows = result.rows as unknown as Delivery[];
  const recent = rows.filter(row => row.sent >= now-day);
  const roles = [...new Set(recent.map(row => row.role))].sort((a,b) => Number(a === null)-Number(b === null) || String(a).localeCompare(String(b)));
  return {
    hours:24,
    recent:measure(recent,enabled),
    previous:measure(rows.filter(row => row.sent < now-day),enabled),
    roles:roles.map(role => ({role,...measure(recent.filter(row => row.role === role),enabled)})),
  };
}
