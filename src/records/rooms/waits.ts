// How long addressed requests waited for a first read, over the whole project.
// A store keeps the read time but not the time of a later start, so this never
// speaks of a start. Unread requests stand beside each median, because a median
// over the read ones alone looks better the more requests stay unread.
import type { SqlExecutor } from '../store/sql.ts';

const day = 86_400_000;
type Delivery = { sent: number; read: number | null; role: string | null };

function measure(rows: Delivery[]) {
  const waits = rows.flatMap(({sent,read}) => read === null ? [] : [Math.max(0,read-sent)]).sort((a,b) => a-b);
  const middle = waits.length >> 1;
  const median = waits.length ? waits.length % 2 ? waits[middle] : (waits[middle-1]+waits[middle])/2 : null;
  return {requests:rows.length,unread:rows.length-waits.length,median_first_read_seconds:median === null ? null : Math.floor(median/1000)};
}

export async function requestWaits(db: Pick<SqlExecutor,'batch'>, project: string, now = Date.now()) {
  // A member of several roles counts once, in the role it joined first. A null
  // state is a request that its sender withdrew.
  const [result] = await db.batch([{
    sql:`SELECT m.sent_at AS sent,d.read_at AS read,
        (SELECT b.role FROM board_members b WHERE b.project=m.project AND b.agent=d.reader ORDER BY b.joined,b.role LIMIT 1) AS role
      FROM room_messages m JOIN room_delivery d ON d.message=m.id
      WHERE m.project=? AND m.kind='request' AND d.addressed=1 AND d.state IS NOT NULL AND m.sent_at>=? AND m.sent_at<=?`,
    params:[project,now-2*day,now],
  }]);
  const rows = result.rows as unknown as Delivery[];
  const recent = rows.filter(row => row.sent >= now-day);
  const roles = [...new Set(recent.map(row => row.role))].sort((a,b) => Number(a === null)-Number(b === null) || String(a).localeCompare(String(b)));
  return {
    hours:24,
    recent:measure(recent),
    previous:measure(rows.filter(row => row.sent < now-day)),
    roles:roles.map(role => ({role,...measure(recent.filter(row => row.role === role))})),
  };
}
