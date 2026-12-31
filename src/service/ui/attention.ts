import type { SqlExecutor } from '../../records/persistence/persistence.ts';
import { title } from './html.ts';

// Issues use the current project name. Only a live claim identifies a current member.
export async function boardAttention(db: SqlExecutor, project: string, roomKey: string, member: string | null = null, all=false) {
  const [result] = await db.batch([{
    sql: `WITH candidates AS (
      SELECT i.id,i.body,i.priority,i.sort_key,s.name AS member,
        (SELECT text FROM issue_items WHERE issue_id=i.id AND kind='ask' AND state='open' ORDER BY n LIMIT 1) AS question,
        (SELECT value FROM json_each(i.labels_json) WHERE value IN ('owner-decision','owner-action') ORDER BY value='owner-decision' DESC LIMIT 1) AS label
      FROM issues i
      LEFT JOIN issue_claims c ON c.issue_id=i.id AND c.released_at IS NULL AND c.expires_at>unixepoch()
        AND c.incarnation=(SELECT incarnation FROM memory_store_identity WHERE singleton=1)
      LEFT JOIN agent_sessions s ON s.project=? AND s.actor=c.actor AND s.session_id=c.session_id
      WHERE i.project=? AND i.status IN ('open','in_progress')
    )
    SELECT id,body,member,question,label FROM candidates
    WHERE (question IS NOT NULL OR label IS NOT NULL) AND (? IS NULL OR member=?)
    ORDER BY priority,sort_key LIMIT ?`,
    params: [roomKey,project,member,member,all?-1:21],
  }]);
  return result.rows.map(row => ({
    id: String(row.id), title: title(String(row.body)),
    question: row.question !== null,
    section: row.question !== null ? "items" : row.label==="owner-decision" ? "decide" : "done",
    reason: row.question !== null ? String(row.question)
      : row.label === 'owner-decision' ? 'オーナーの判断待ち' : 'オーナーの対応待ち',
    member: row.member === null ? null : String(row.member),
  }));
}

// Use the Rooms audience and visibility rule. A direct message or a broadcast
// addressed to everybody lacks an unaddressed copy and stays off the Board.
export async function unanswered(db: SqlExecutor, roomKey: string, member: string | null = null) {
  const [result] = await db.batch([{
    sql: `SELECT w.name AS writer,a.name AS recipient,count(*) AS total,min(m.sent_at) AS oldest
      FROM room_messages m JOIN room_delivery d ON d.message=m.id
      JOIN agent_tags w ON w.id=m.writer JOIN agent_tags a ON a.id=d.reader
      WHERE m.project=? AND m.kind='request' AND m.room<>'#help'
        AND d.addressed=1 AND d.state='delivered'
        AND (? IS NULL OR w.name=? OR a.name=?)
        AND NOT EXISTS (SELECT 1 FROM retired_agents WHERE agent IN (w.id,a.id))
        AND EXISTS (SELECT 1 FROM room_delivery copy WHERE copy.message=m.id AND copy.addressed=0)
        AND NOT EXISTS (
          SELECT 1 FROM room_messages reply JOIN room_delivery back ON back.message=reply.id
          WHERE reply.reply_to=m.id AND reply.writer=d.reader AND back.reader=m.writer
        )
      GROUP BY w.name,a.name
      ORDER BY w.name,a.name`,
    params:[roomKey,member,member,member],
  }]);
  return result.rows;
}
