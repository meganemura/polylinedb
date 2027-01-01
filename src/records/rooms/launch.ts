// Owns the presses that ask for a Claude: who pressed, for what, and how it
// ended. A person presses on the board, one started session takes the press,
// and the board rules for a handover or an opening then apply. Sending belongs
// to the service. The sender has no idempotency key, so this record alone makes
// sure that one press starts the work once, however often it is sent.
import type { SqlExecutor } from '../store/sql.ts';
import { PolylinedbError } from '../store/errors.ts';
import { deliverReviews } from './mission-review.ts';
import { joinRole } from './board.ts';
import { relief } from './relief.ts';
import { decideJob } from './staffing.ts';

type DB = Pick<SqlExecutor,'batch'>;
type Who = { actor: string; session: string };
export type LaunchTarget = { member: string; role: string } | { job: number };
export type LaunchSent = { kind: 'sent'; url?: string } | { kind: 'unknown' } | { kind: 'refused'; note: string };

// A press that nobody took or finished in this time may be pressed again, and
// a session that comes late cannot act on a wish that is no longer current.
export const launchLife = 3_600_000;
// Each send may start one more session, so a repeat waits this long after the last one. A send
// ends within seconds, so one that still looks open by then was cut off, and may be repeated too.
// While nobody has taken a press, taken_at holds the time of its last repeat.
const resendWait = 60_000;
const rested = "state IN ('sending','waiting') AND pressed_at>? AND coalesce(taken_at,pressed_at)<=?";
const open = "state IN ('sending','waiting','taken')";
const conflict = (reason: string) => new PolylinedbError('staffing_conflict',reason,409);

async function ready(db: DB): Promise<boolean> {
  const [table] = await db.batch([{sql:"SELECT 1 FROM sqlite_schema WHERE type='table' AND name='board_launches'",params:[]}]);
  return table.rows.length > 0;
}

// Presses of the last day, newest first. Null means that the table is missing.
export async function launches(db: DB, project: string, now = Date.now()) {
  if (!await ready(db)) return null;
  const [rows] = await db.batch([{
    sql:`SELECT l.id,l.operation,l.role,l.job,l.successor,l.pressed_at,l.url,l.note,t.name AS member,
        CASE WHEN l.${open} AND l.pressed_at<=? THEN 'expired' ELSE l.state END AS state,(l.${rested}) AS resend
      FROM board_launches l LEFT JOIN agent_tags t ON t.id=l.member
      WHERE l.project=? AND l.pressed_at>? ORDER BY l.id DESC LIMIT 50`,
    params:[now-launchLife,now-launchLife,now-resendWait,project,now-86_400_000],
  }]);
  return rows.rows;
}

// The name is settled at the press, so that the handover can name its
// successor before that session exists. An agent name has only ASCII letters.
function nameFor(wanted: string, taken: ReadonlySet<string>): string {
  const base = wanted.toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-+|-+$/g,'').slice(0,48) || 'agent';
  const name = 'claude-'+base;
  for (let n = 1;; n++) {
    const next = n === 1 ? name : `${name}-${n}`;
    if (!taken.has(next)) return next;
  }
}

export async function pressLaunch(db: DB, project: string, by: string, target: LaunchTarget, now = Date.now()) {
  const [names] = await db.batch([{
    sql:`SELECT name FROM agent_tags WHERE project=? UNION SELECT name FROM agent_aliases WHERE project=?
      UNION SELECT successor FROM board_launches WHERE project=? AND ${open}`,params:[project,project,project],
  },{
    sql:`UPDATE board_launches SET state='failed',ended_at=?,note='expired' WHERE project=? AND ${open} AND pressed_at<=?`,
    params:[now,project,now-launchLife],
  }]);
  const taken = new Set(names.rows.map(row => String(row.name)));
  const columns = 'INSERT INTO board_launches(project,operation,role,member,joined,job,successor,pressed_by,pressed_at,state)';
  let insert;
  if ('job' in target) {
    const [jobs] = await db.batch([{
      sql:"SELECT role,state FROM staffing_jobs WHERE project=? AND id=? AND state IN ('pending','open')",params:[project,target.job],
    }]);
    const job = jobs.rows[0];
    if (!job) throw conflict('この募集はもう開いていません。');
    if (job.state === 'pending') await decideJob(db,project,null,target.job,true);
    const successor = nameFor(/[a-z0-9]/i.test(String(job.role)) ? String(job.role) : `job-${target.job}`,taken);
    insert = {
      sql:`${columns} SELECT project,'opening',role,NULL,NULL,id,?,?,?,'sending' FROM staffing_jobs
        WHERE project=? AND id=? AND state='open' ON CONFLICT DO NOTHING RETURNING id`,
      params:[successor,by,now,project,target.job],
    };
  } else {
    // A pause covers an agent with one role. Its other roles would lose their member without a word.
    const successor = nameFor(target.member.replace(/^(?:codex|grok|agy|antigravity)-/,''),taken);
    insert = {
      sql:`${columns} SELECT m.project,'takeover',m.role,m.agent,m.joined,NULL,?,?,?,'sending'
        FROM board_members m JOIN agent_tags t ON t.id=m.agent
        WHERE m.project=? AND m.role=? AND t.name=? AND t.kind<>'claude'
          AND t.id NOT IN (SELECT agent FROM retired_agents)
          AND NOT EXISTS(SELECT 1 FROM board_members b WHERE b.agent=m.agent AND b.joined<>m.joined)
        ON CONFLICT DO NOTHING RETURNING id`,
      params:[successor,by,now,project,target.role,target.member],
    };
  }
  const [pressed] = await db.batch([insert]);
  // A second press finds the first one and sends nothing.
  return pressed.rows.length ? Number(pressed.rows[0].id) : null;
}

// Only one session can take the press, so sending again never starts the work twice. Presses at the same moment send once.
// The mark 'again' keeps a refusal of the repeat from ending a press whose first send may have started a session.
export async function resendLaunch(db: DB, project: string, id: number, now = Date.now()): Promise<boolean> {
  const [row] = await db.batch([{
    sql:`UPDATE board_launches SET state='sending',note='again',taken_at=? WHERE project=? AND id=? AND ${rested} RETURNING id`,
    params:[now,project,id,now-launchLife,now-resendWait],
  }]);
  return row.rows.length > 0;
}

// The session may take the press before this runs, so only an untaken one changes its state.
export async function settleLaunch(db: DB, id: number, sent: LaunchSent, now = Date.now()): Promise<void> {
  await db.batch([sent.kind === 'refused' ? {
    sql:`UPDATE board_launches SET state=CASE WHEN note='again' THEN 'waiting' ELSE 'unsent' END,
      ended_at=CASE WHEN note='again' THEN NULL ELSE ? END,note=? WHERE id=? AND state='sending'`,params:[now,sent.note,id],
  } : {
    sql:`UPDATE board_launches SET url=coalesce(?,url),note=CASE WHEN state='sending' THEN ? ELSE note END,
      state=CASE WHEN state='sending' THEN 'waiting' ELSE state END WHERE id=?`,
    params:[sent.kind === 'sent' ? sent.url ?? null : null,sent.kind === 'unknown' ? 'unknown' : null,id],
  }]);
}

const view = `SELECT l.id AS launch,l.operation,l.role,t.name AS member,l.job,l.successor AS register_as,l.pressed_at,l.state
  FROM board_launches l LEFT JOIN agent_tags t ON t.id=l.member`;

// One session takes one press. Repeating the call returns the same press. A
// registered session has its own name and could never join as the successor.
export async function takeLaunch(db: DB, project: string, who: Who, now = Date.now()) {
  if (!await ready(db)) return {launch:null};
  const since = now-launchLife;
  const held = `l.project=? AND l.actor=? AND l.session_id=? AND l.state='taken' AND l.pressed_at>?`;
  const [,mine] = await db.batch([{
    sql:`UPDATE board_launches SET state='taken',actor=?,session_id=?,taken_at=? WHERE id=(
        SELECT id FROM board_launches WHERE project=? AND state IN ('sending','waiting') AND pressed_at>? ORDER BY id LIMIT 1)
      AND NOT EXISTS(SELECT 1 FROM board_launches WHERE project=? AND actor=? AND session_id=?)
      AND NOT EXISTS(SELECT 1 FROM agent_sessions WHERE project=? AND actor=? AND session_id=?)`,
    params:[who.actor,who.session,now,project,since,project,who.actor,who.session,project,who.actor,who.session],
  },{sql:`${view} WHERE ${held}`,params:[project,who.actor,who.session,since]}]);
  return mine.rows[0] ?? {launch:null};
}

async function owned(db: DB, project: string, who: Who, id: number) {
  const [rows] = await db.batch([{
    sql:`SELECT l.*,t.name AS member_name,a.id AS agent,
        EXISTS(SELECT 1 FROM board_members m WHERE m.project=l.project AND m.role=l.role AND m.agent=a.id AND m.actor=l.actor AND m.session_id=l.session_id)
          AND NOT EXISTS(SELECT 1 FROM board_members m WHERE m.project=l.project AND m.joined=l.joined) AS inside,
        EXISTS(SELECT 1 FROM staffing_jobs j WHERE j.id=l.job AND j.state='open') AS vacant
      FROM board_launches l LEFT JOIN agent_tags t ON t.id=l.member
      LEFT JOIN agent_sessions s ON s.project=l.project AND s.actor=l.actor AND s.session_id=l.session_id AND s.name=l.successor
      LEFT JOIN agent_tags a ON a.project=s.project AND a.name=s.name
      WHERE l.project=? AND l.id=? AND l.actor=? AND l.session_id=?`,params:[project,id,who.actor,who.session],
  }]);
  const row = rows.rows[0];
  if (!row) throw conflict(`This session did not take launch ${id}. Use action take.`);
  return row;
}

export async function joinLaunch(db: DB, project: string, who: Who, id: number, now = Date.now()) {
  const row = await owned(db,project,who,id);
  const result = {launch:id,operation:row.operation,role:row.role,member:row.member_name,state:'joined',next:'resume'};
  if (row.state === 'joined') return result;
  if (row.state !== 'taken' || Number(row.pressed_at) <= now-launchLife) throw conflict(`Launch ${id} has ended. Start nothing for it.`);
  if (row.agent === null) throw conflict(`Register first with agent_register: agent ${row.successor}, kind claude, and this session_id.`);
  const role = String(row.role), member = String(row.member_name);
  // A repeated call after a lost answer finds its own membership. Joining the role
  // by hand does not finish a handover while the membership of the press remains.
  if (!row.inside) {
    if (row.operation === 'opening') {
      if (!row.vacant) throw conflict(`Job ${row.job} is no longer open. Report it with action fail.`);
      await joinRole(db,project,who,role,Number(row.agent),Number(row.job)).catch((error: unknown) => {
        throw error instanceof PolylinedbError ? conflict(`Job ${row.job} is no longer open. Report it with action fail.`) : error;
      });
    } else {
      // The person's press stands in for the outgoing member's own offer, and the
      // reason says so. The membership of the press must still be the current one.
      await db.batch([{
        sql:`INSERT INTO agent_reliefs(project,role,member,successor,manager,actor,session_id,joined,reason,offered_at)
          SELECT m.project,m.role,m.agent,?,m.agent,m.actor,m.session_id,m.joined,
            CASE WHEN coalesce((SELECT language FROM board_settings WHERE project=m.project),'ja')='ja'
              THEN 'オーナーが Board で Claude への引き継ぎを指示(記録 '||?||')'
              ELSE 'The owner asked on the board for a handover to Claude (launch '||?||')' END,?
          FROM board_members m WHERE m.project=? AND m.joined=? AND m.agent=? AND m.role=?
          ON CONFLICT(member) WHERE accepted_token IS NULL DO UPDATE SET
            role=excluded.role,successor=excluded.successor,manager=excluded.manager,actor=excluded.actor,
            session_id=excluded.session_id,joined=excluded.joined,reason=excluded.reason,return_at=NULL,offered_at=excluded.offered_at`,
        params:[Number(row.agent),id,id,now,project,Number(row.joined),Number(row.member),role],
      }]);
      await relief(db,project,who,member,role,String(row.successor),'accept');
    }
  }
  await db.batch([{sql:"UPDATE board_launches SET state='joined',ended_at=? WHERE id=? AND state='taken'",params:[now,id]}]);
  return result;
}

export async function failLaunch(db: DB, project: string, who: Who, id: number, reason: string, now = Date.now()) {
  await owned(db,project,who,id);
  const [ended] = await db.batch([{
    sql:"UPDATE board_launches SET state='failed',ended_at=?,note=? WHERE id=? AND state='taken' RETURNING id",params:[now,reason.trim(),id],
  }]);
  if (!ended.rows.length) throw conflict(`Launch ${id} has already ended.`);
  return {launch:id,state:'failed'};
}

// Only the human board route calls this. It takes back what nobody has filled yet.
// A department with an open job never had a member, so it goes with the job. The job stays as the record.
export async function withdrawJob(db: DB, project: string, job: number, now = Date.now()): Promise<{role:string;kind:string}> {
  const live = now-launchLife;
  // Without the table nobody can have pressed. An expired press starts nothing any more.
  const starting = await ready(db) ? `EXISTS(SELECT 1 FROM board_launches WHERE job=staffing_jobs.id AND ${open} AND pressed_at>?)` : '?<0';
  const [result,,seen] = await db.batch([{
    sql:`UPDATE staffing_jobs SET state='retired',reviewer='human' WHERE project=? AND id=? AND state='open'
      AND NOT ${starting}
      AND (kind='opening' OR NOT EXISTS(SELECT 1 FROM board_roles r WHERE r.project=staffing_jobs.project AND r.parent=staffing_jobs.role)
        AND NOT EXISTS(SELECT 1 FROM staffing_jobs j WHERE j.project=staffing_jobs.project AND j.parent=staffing_jobs.role AND j.id<>staffing_jobs.id AND j.state IN ('pending','open'))
        AND NOT EXISTS(SELECT 1 FROM board_members m WHERE m.project=staffing_jobs.project AND m.role=staffing_jobs.role))
      RETURNING role,kind`,params:[project,job,live],
  },{
    sql:`DELETE FROM board_roles WHERE changes()=1 AND project=? AND role=(SELECT role FROM staffing_jobs WHERE id=? AND project=? AND kind='role')`,
    params:[project,job,project],
  },{
    sql:`SELECT state,${starting} AS starting FROM staffing_jobs WHERE project=? AND id=?`,params:[live,project,job],
  },...deliverReviews(project)]);
  const done = result.rows[0], left = seen.rows[0];
  if (done) return {role:String(done.role),kind:String(done.kind)};
  throw conflict(left?.state!=='open' ? 'この枠はもう開いていません。画面を開き直してください。'
    : left.starting ? 'Claude の起動を頼んだあとなので、取り消せません。参加するか失敗するまで待ってください。'
    : '下の部署か担当者がいるので、取り消せません。先に下の部署を取り消してください。');
}
