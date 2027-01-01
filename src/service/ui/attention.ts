import { ownerAction } from '../../records/index.ts';
import type { SqlExecutor } from '../../records/persistence/persistence.ts';
import { title, type OwnerItem } from './html.ts';
import type { visualBoard } from './roster.ts';

type Board = Awaited<ReturnType<typeof visualBoard>>;

/** The nearest leader above who may approve this opening. Null leaves it to the owner. */
export function delegatedReviewer(roles: Board['roles'], job: Board['jobs'][number]) {
  let parent = job.parent;
  const seen = new Set<unknown>();
  while (parent && !seen.has(parent)) {
    seen.add(parent);
    const manager = roles.find(r=>r.role===parent);
    if (manager?.hiring && manager.leader) return String(manager.leader);
    parent = manager?.parent;
  }
  return null;
}

// Every page with the side panel shows this one list, so no page can claim that
// nothing waits while another lists work. Without a board only tickets count.
export async function ownerItems(db: SqlExecutor, project: string, board?: Pick<Board,'agents'|'jobs'|'roles'|'members'> | null): Promise<OwnerItem[]> {
  const [result] = await db.batch([{
    // The index on tool, project and status reads only the unfinished issues, so the closed ones cost nothing.
    sql: `WITH RECURSIVE tools(tool) AS (
      SELECT min(tool) FROM issues
      UNION ALL SELECT (SELECT min(tool) FROM issues WHERE tool>t.tool) FROM tools t WHERE t.tool IS NOT NULL
    ), candidates AS (
      SELECT i.id,i.body,i.priority,i.sort_key,
        (SELECT text FROM issue_items WHERE issue_id=i.id AND kind='ask' AND state='open' ORDER BY n LIMIT 1) AS question,
        (SELECT value FROM json_each(i.labels_json) WHERE value IN ('owner-decision','owner-action') ORDER BY value='owner-decision' DESC LIMIT 1) AS label
      FROM tools CROSS JOIN issues i ON i.tool=tools.tool WHERE i.project=? AND i.status IN ('open','in_progress')
    )
    SELECT id,body,question,label FROM candidates
    WHERE question IS NOT NULL OR label IS NOT NULL
    ORDER BY priority,sort_key`,
    params: [project],
  }]);
  const page = '/ui/board?project='+encodeURIComponent(project);
  const items: OwnerItem[] = result.rows.map(row => {
    const name = title(String(row.body)) || String(row.id);
    const section = row.question !== null ? 'items' : row.label === 'owner-decision' ? 'decide' : 'done';
    return { href:`/ui/i/${encodeURIComponent(String(row.id))}#${section}`, source:String(row.id),
      text:row.question !== null ? String(row.question) : name, context:row.question !== null ? name : '',
      action:section === 'items' ? '質問に答える' : section === 'decide' ? '判断する' : '完了を報告する' };
  });
  if (!board) return items;
  // A blocker older than 15 minutes stays on the member page as an earlier one.
  const cutoff = Date.now() - 15 * 60_000;
  for (const agent of board.agents) {
    const wake = /^オーナーのみ[：:]/u.test(String(agent.standby ?? ''));
    const raw = String((wake ? agent.standby : agent.blocker) ?? '');
    const question = (wake ? /^オーナーのみ[：:]\s*(.*)$/su : /^オーナー確認[：:]\s*(.*)$/su).exec(raw)?.[1];
    if (question === undefined || (!wake && Number(agent.last_check) < cutoff)) continue;
    const roles = board.members.filter(m=>m.name===agent.name).map(m=>String(m.role)).join('・');
    const action = ownerAction(raw);
    if (action) {
      items.push({ href: action.href ?? page+'&agent='+encodeURIComponent(String(agent.name)), source:String(agent.name),
        text:action.question, destination:action.destination, context:roles || '部署未設定',
        action:action.href ? '開く · '+action.destination : '会話で回答 · '+action.destination });
      continue;
    }
    items.push({ href:page+'&agent='+encodeURIComponent(String(agent.name)), source:String(agent.name),
      text:question || 'オーナーの確認が必要です', context:roles || '部署未設定', action:'担当者の質問を見る' });
  }
  for (const job of board.jobs) {
    if (job.state !== 'pending' || delegatedReviewer(board.roles,job)) continue;
    items.push({ href:page+'&records=1#job-'+String(job.id), source:String(job.role),
      text:`${String(job.role)}の${job.kind==='role'?'新設':'増員'}を承認しますか`, context:'提案者 '+String(job.proposer), action:'提案と募集を確認' });
  }
  return items;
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
