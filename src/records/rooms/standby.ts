import type { SqlExecutor } from '../store/sql.ts';

// Alert on declared standby or on a missed request with no later room contact.
// The direct leader handles members. Their parent handles a leader on standby.
export async function standbyAttention(db:Pick<SqlExecutor,'batch'>, project:string, who:{actor:string;session:string}) {
  const now=Date.now(),cutoff=now-15*60_000;
  try {
    const [result]=await db.batch([{
      sql:`WITH supervised AS (
        SELECT DISTINCT b.agent FROM current_managers c JOIN board_leads l ON l.project=c.project
        JOIN board_members b ON b.project=l.project AND b.role=l.role
        WHERE c.project=?1 AND c.actor=?2 AND c.session_id=?3 AND b.agent<>c.agent
          AND c.role=CASE WHEN b.agent=l.leader THEN l.parent ELSE l.role END
      )
      INSERT OR IGNORE INTO standby_notices(message,reader,notified_at)
        SELECT d.message,d.reader,?4 FROM supervised s JOIN agent_tags a ON a.id=s.agent
        JOIN room_delivery d ON d.reader=a.id AND d.project=a.project
        JOIN room_messages m ON m.id=d.message AND m.project=a.project
        WHERE a.project=?1
          AND a.last_check<=?5 AND coalesce(a.next_check,0)<=?4
          AND NOT EXISTS (SELECT 1 FROM retired_agents r WHERE r.agent=a.id)
          AND d.addressed=1 AND m.kind='request'
          AND (
            (substr(a.status,1,1)=char(10) AND substr(a.status,2) NOT GLOB '休止中[：:]*'
              AND ((d.state='delivered' AND m.sent_at<=?5) OR (d.state='started' AND d.expected<=?5)))
            OR (a.status IS NULL AND length(trim(a.task))>0 AND d.state='delivered'
              AND a.last_check<m.sent_at AND m.sent_at<=?6)
          )
          AND NOT EXISTS (SELECT 1 FROM standby_notices n WHERE n.message=d.message AND n.reader=d.reader)
        RETURNING (SELECT name FROM agent_tags WHERE id=reader) AS member`,
      params:[project,who.actor,who.session,now,cutoff,now-30*60_000],
    }]);
    return [...new Set(result.rows.map(row=>String(row.member)))].sort();
  } catch (error) {
    if (/no such table: (main\.)?standby_notices\b/i.test(String(error))) return [];
    throw error;
  }
}
