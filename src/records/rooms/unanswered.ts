// An agent answers the requests addressed to it before it takes the next work.
// Advice alone did not do this, so taking new work is refused while one waits.
// Only the start of other work asks here: work already held, a handover, mail
// and every way to answer stay open, or a refusal would stop the answer itself.
import type { SqlExecutor } from '../store/sql.ts';
import { PolylinedbError } from '../store/errors.ts';
import { mayAnswer } from './mission-review.ts';

type Db = Pick<SqlExecutor,'batch'>;
type Who = { actor: string; session: string };

// Mail keeps arriving while an agent answers. A fresh unread request waits for
// the next break, unless it is urgent, so that answering comes to an end.
const grace = 600_000;
const shown = 5;
const issueId = /(?<![A-Za-z0-9-])[a-z][a-z0-9]{0,15}-[1-9][0-9]*(?:\.[1-9][0-9]*){0,7}(?![A-Za-z0-9])/g;
const issuesIn = (text: unknown): string[] => String(text ?? '').match(issueId) ?? [];

// A new name for this session's own work is no next work, and a forum claim is
// itself an answer to the forum's moderator.
async function startsNewWork(db: Db, who: Who, issues: string[]): Promise<boolean> {
  const [named] = await db.batch([{
    sql:`SELECT EXISTS(SELECT 1 FROM claim_requests WHERE issue_id=i.id AND actor=? AND session_id=?)
        OR EXISTS(SELECT 1 FROM forum_seats WHERE issue_id=i.id AND actor=? AND session_id=?) AS held
      FROM issues i WHERE i.id IN (SELECT value FROM json_each(?))`,
    params:[who.actor,who.session,who.actor,who.session,JSON.stringify(issues)],
  }]);
  return named.rows.some(row => !row.held);
}

async function requireAnswers(db: Db, who: Who, now: number): Promise<void> {
  const [open] = await db.batch([{
    // A reply answers a request, as the board counts it. A start answers it
    // until its own estimate passes, and then only a new state does. A mission
    // review reaches the roles below through its state, so a reply is not enough.
    // A review or a draft that this session may not answer holds up nobody.
    sql:`SELECT m.id,(SELECT name FROM agent_tags WHERE id=m.writer) AS writer,
        coalesce((SELECT current_name FROM room_projects WHERE project=m.project),m.project) AS project
      FROM agent_sessions s JOIN agent_tags a USING(project,name)
      JOIN room_delivery d ON d.reader=a.id JOIN room_messages m ON m.id=d.message
      WHERE s.actor=? AND s.session_id=? AND a.id NOT IN (SELECT agent FROM retired_agents)
        AND m.kind='request' AND d.addressed=1 AND (m.send_key NOT GLOB 'mission-[rp]*' OR ${mayAnswer('m')}) AND (
          (d.state='started' AND d.expected<?) OR
          (d.state='delivered' AND (d.read_at IS NOT NULL OR m.urgency='now' OR m.sent_at<?)
            AND (m.send_key GLOB 'mission-review:*'
              OR NOT EXISTS(SELECT 1 FROM room_messages r WHERE r.reply_to=m.id AND r.writer=a.id))))
      ORDER BY m.urgency<>'now',m.id`,
    params:[who.actor,who.session,who.actor,who.session,now,now-grace],
  }]);
  const count = open.rows.length;
  if (!count) return;
  const requests = open.rows.slice(0,shown).map(row => `${row.id} from ${row.writer} in ${row.project}`);
  // A refused call is still contact, so the board does not show a silent agent.
  await db.batch([{
    sql:'UPDATE agent_tags SET last_check=? WHERE id IN (SELECT a.id FROM agent_sessions s JOIN agent_tags a USING(project,name) WHERE s.actor=? AND s.session_id=?)',
    params:[now,who.actor,who.session],
  }]);
  // The IDs stand in the message, because a released CLI rejects details on a code it does not know.
  throw new PolylinedbError('requests_waiting',
    `Answer ${count} waiting ${count === 1 ? 'request' : 'requests'} before new work: ${requests.join(', ')}${count > shown ? ' and more' : ''}. `
    + 'Read each with inbox, then use request_update with done, declined, or started with an estimate that you keep. Then repeat this call.',
    409);
}

// The task line names the work. One that names no further issue is a new wording.
// An issue beside the current one still counts: "finish pd-1, then pd-2" starts pd-2.
// So does a planned issue that moves to the front.
export async function requireAnswersForTask(db: Db, who: Who, prior: string, task: string, now = Date.now()): Promise<void> {
  const before = issuesIn(prior);
  const issues = [...new Set(issuesIn(task))].filter((id, at) => !before.includes(id) || (at === 0 && id !== before[0]));
  if (!issues.length) return;
  if (await startsNewWork(db,who,issues)) await requireAnswers(db,who,now);
}

export async function requireAnswersForClaim(db: Db, actor: string, session: string, issue: string, now = Date.now()): Promise<void> {
  // A store that never used rooms may lack their tables.
  const [rooms] = await db.batch([{sql:"SELECT 1 FROM sqlite_schema WHERE type='table' AND name='forum_seats'",params:[]}]);
  if (!rooms.rows.length) return;
  // The first issue of the task is the work in hand. A later one may be a plan.
  const [tasks] = await db.batch([{
    sql:'SELECT a.task FROM agent_sessions s JOIN agent_tags a USING(project,name) WHERE s.actor=? AND s.session_id=?',params:[actor,session],
  }]);
  if (!tasks.rows.length || tasks.rows.some(row => issuesIn(row.task)[0] === issue)) return;
  const who = {actor,session};
  if (await startsNewWork(db,who,[issue])) await requireAnswers(db,who,now);
}
