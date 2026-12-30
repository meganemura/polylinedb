import type { SqlExecutor } from '../../records/persistence/persistence.ts';
import { title } from './html.ts';

// Issues use the current project name. Room sessions retain their original project key.
export async function boardAttention(db: SqlExecutor, project: string, roomKey: string) {
  const [result] = await db.batch([{
    sql: `WITH candidates AS (
      SELECT i.id,i.body,i.priority,i.sort_key,s.name AS member,
        (SELECT text FROM issue_items WHERE issue_id=i.id AND kind='ask' AND state='open' ORDER BY n LIMIT 1) AS question,
        (SELECT value FROM json_each(i.labels_json) WHERE value IN ('owner-decision','owner-action') ORDER BY key LIMIT 1) AS label,
        (SELECT CASE WHEN b.project=i.project THEN b.body ELSE '別プロジェクトの課題' END
          FROM dependencies d JOIN issues b ON b.id=d.blocker_id
          WHERE d.dependent_id=i.id AND b.status<>'closed' ORDER BY b.priority,b.sort_key LIMIT 1) AS blocker,
        i.status='in_progress' AND c.expires_at<=unixepoch() AS expired
      FROM issues i
      LEFT JOIN issue_claims c ON c.issue_id=i.id AND c.released_at IS NULL
        AND c.incarnation=(SELECT incarnation FROM memory_store_identity WHERE singleton=1)
      LEFT JOIN agent_sessions s ON s.project=? AND s.actor=c.actor AND s.session_id=c.session_id
      WHERE i.project=? AND i.status IN ('open','in_progress')
    )
    SELECT id,body,member,question,label,blocker FROM candidates
    WHERE question IS NOT NULL OR label IS NOT NULL OR blocker IS NOT NULL OR expired
    ORDER BY (question IS NOT NULL OR label IS NOT NULL) DESC,priority,sort_key LIMIT 20`,
    params: [roomKey,project],
  }]);
  return result.rows.map(row => {
    const reason = row.question !== null ? String(row.question)
      : row.label === 'owner-decision' ? 'オーナーの判断待ち'
      : row.label === 'owner-action' ? 'オーナーの対応待ち'
      : row.blocker !== null ? `前提の課題が未完了「${title(String(row.blocker))}」`
      : '作業の担当期限が切れています';
    return {
      id: String(row.id), title: title(String(row.body)), reason,
      owner: row.question !== null || row.label !== null,
      member: row.member === null ? null : String(row.member),
    };
  });
}
