import { withFormerNames, departmentNames, formerLabels } from './rename-role.ts';
import { metricsMissing } from './metrics.ts';
import { PolylinedbError } from '../store/errors.ts';
import type { SqlExecutor } from '../store/sql.ts';

// A null state on an addressed request is a sender withdrawal. Notices
// and broadcast copies also have null states and must remain readable.
const pending = "d.read_at IS NULL AND (d.addressed=0 OR m.kind='notice' OR d.state='delivered')";

// Addressed replies to my own messages and help on my current blocker cannot wait.
const immediate = "(m.urgency='now' OR EXISTS (SELECT 1 FROM room_messages original WHERE original.id=m.reply_to AND original.writer=d.reader) OR (m.room='#help' AND EXISTS (SELECT 1 FROM agent_tags t WHERE t.id=d.reader AND t.topic=m.topic)))";

export function unreadCounts(agent: number) {
  return {
    sql: `SELECT count(*) FILTER (WHERE addressed = 1) AS unread,
      count(*) FILTER (WHERE addressed = 1 AND ${immediate}) AS urgent,
      count(*) FILTER (WHERE addressed = 0) AS other
      FROM room_delivery d JOIN room_messages m ON m.id = d.message
      WHERE reader = ? AND ${pending}`,
    params: [agent],
  };
}

export function summary({ unread, urgent, other }: Record<string,unknown>, atBreak = false) {
  return { unread, urgent, other, next: urgent || (atBreak && unread) ? 'read' : 'continue' };
}

// A role label is a routing hint. The recipient still checks scope and acquires a claim.
// Use the stable room key for membership and the current issue project after a rename.
type WorkScope = { roomKey:string; project:string; actor:string; session:string; previousTask:string; repeatedWait:boolean };

async function readyForRole(db: Pick<SqlExecutor,'batch'>, scope: WorkScope) {
  const aliases=await withFormerNames(async history=>{
    if (!history) return [];
    const [names]=await db.batch([departmentNames(scope.roomKey,true)]);
    return formerLabels(names.rows);
  });
  // An explicit removal has a row with a null department. Only an issue
  // with no assignment history may fall back to its old role label.
  const legacy = "EXISTS (SELECT 1 FROM json_each(i.labels_json) WHERE value IN (SELECT label FROM assignments))";
  const read = (departments:boolean) => db.batch([{
    sql: `WITH membership AS (SELECT role,project FROM board_members
      WHERE project=? AND actor=? AND session_id=?), assignments(label) AS (
      SELECT 'role:' || lower(replace(role,' ','-')) FROM membership
      UNION ALL SELECT 'role:' || lower(replace(a.value->>0,' ','-')) FROM membership m JOIN json_each(?) a ON m.role=(a.value->>1)
    )
    SELECT i.id FROM issues i
    ${departments ? 'LEFT JOIN issue_departments p ON p.issue=i.id LEFT JOIN departments d ON d.id=p.department AND d.closed IS NULL' : ''}
    WHERE EXISTS (SELECT 1 FROM assignments) AND i.project=? AND i.status='open'
      AND NOT EXISTS (SELECT 1 FROM json_each(?) WHERE value=i.id)
      AND EXISTS (SELECT 1 FROM json_each(i.labels_json) WHERE value='ready')
      AND ${departments ? `CASE WHEN p.issue IS NULL THEN ${legacy}
        ELSE EXISTS (SELECT 1 FROM membership a WHERE a.project=d.project AND a.role=d.name) END` : legacy}
      AND NOT EXISTS (SELECT 1 FROM json_each(i.labels_json)
        WHERE value IN ('main-lock','main-wait','owner-decision','owner-action'))
      AND NOT EXISTS (SELECT 1 FROM issue_items WHERE issue_id=i.id AND kind='ask' AND state='open')
      AND NOT EXISTS (SELECT 1 FROM dependencies d JOIN issues b ON b.id=d.blocker_id
        WHERE d.dependent_id=i.id AND b.status<>'closed')
      AND NOT EXISTS (SELECT 1 FROM issue_claims c JOIN memory_store_identity s
        ON s.singleton=1 AND s.incarnation=c.incarnation
        WHERE c.issue_id=i.id AND c.released_at IS NULL AND c.expires_at>unixepoch())
    ORDER BY i.priority,${departments ? 'p.position IS NULL,p.position,' : ''}i.sort_key LIMIT 1`,
    params:[scope.roomKey,scope.actor,scope.session,JSON.stringify(aliases),scope.project,
      JSON.stringify(scope.previousTask.match(/[a-zA-Z][a-zA-Z0-9_-]*-[0-9]+(?:\.[0-9]+)*/g) ?? [])],
  }]);
  const [result] = await read(true).catch(error=>{
    if (!metricsMissing(error)) throw error;
    return read(false);
  });
  return result.rows[0]?.id;
}
type Notice = { room: string; body: string; mentions: number[]; urgency: 'now' | 'break'; kind?: 'notice' | 'request'; replyTo?: number; direct?: boolean };

// The caller resolves the authenticated tag once. Message input cannot override it.
export function roomSession(db: Pick<SqlExecutor, 'batch'>, agent: number, now = Date.now) {
  const page = (urgentOnly:boolean, fields = 'd.message') => `SELECT ${fields} FROM room_delivery d JOIN room_messages m ON m.id=d.message
    WHERE d.reader = ? AND d.addressed = ? AND ${pending} ${urgentOnly ? "AND "+immediate : ""} ORDER BY d.message LIMIT 25`;
  return {
    async send({ room, body, mentions, urgency, kind = 'notice', replyTo, direct = false }: Notice) {
      if (!room.trim() || !body.trim() || body.length > 4000 ||
          mentions.some(id => !Number.isSafeInteger(id) || id === agent)) {
        throw new Error('Invalid notice');
      }
      // Insert all recipients in one statement. A non-member mention fails the
      // foreign key and rolls back the message as well as every delivery.
      const key = crypto.randomUUID();
      const [insert, , counts] = await db.batch([{
        sql: `INSERT INTO room_messages(project,room,send_key,writer,body,sent_at,urgency,kind,reply_to)
          SELECT project,?,?,?,?,?,?,?,? FROM agent_tags WHERE id=? AND id NOT IN (SELECT agent FROM retired_agents)
            AND NOT EXISTS(SELECT 1 FROM retired_agents WHERE agent IN (SELECT value FROM json_each(?))) RETURNING id`,
        params: [room,key,agent,body,now(),urgency,kind,replyTo ?? null,agent,JSON.stringify(mentions)],
      }, {
        sql: `WITH mentions AS (SELECT value AS id FROM json_each(?)),
          recipients AS (
            SELECT agent AS id FROM room_members WHERE project =
              (SELECT project FROM agent_tags WHERE id = ?) AND room = ? AND agent <> ? AND ? = 0 AND agent NOT IN (SELECT agent FROM retired_agents)
            UNION SELECT id FROM mentions
          )
          INSERT INTO room_delivery(project,room,message,reader,addressed,state)
          SELECT m.project,m.room,m.id,r.id,r.id IN (SELECT id FROM mentions),
            CASE WHEN m.kind = 'request' AND r.id IN (SELECT id FROM mentions) THEN 'delivered' END
          FROM room_messages m CROSS JOIN recipients r WHERE m.send_key = ?`,
        params: [JSON.stringify(mentions), agent, room, agent, Number(direct), key],
      }, unreadCounts(agent)]);
      if (!insert.rows.length) throw new PolylinedbError('staffing_conflict','Refresh team_board before sending to retired agents.',409);
      return { message: Number(insert.rows[0].id), ...summary(counts.rows[0]) };
    },

    async check(status?: string, nextCheck?: number, work: {signal_role?:string; percent?:number; target?:string; signal?:string; progress?:string; evidence?:string; need?:string; at_break?: boolean; standby?: string; finished?: boolean; done_messages?: number[]; task?: string; blocker?: string; resolved?: boolean} = {}, scope?: WorkScope) {
      if (status !== undefined && (status.length > 160 || /[\r\n]/.test(status))) {
        throw new Error('Invalid status');
      }
      // Ordinary status lines cannot contain a newline. Reserve it for explicit standby.
      const report = work.standby ? '\n' + work.standby : status ?? null;
      const done = work.done_messages;
      const ids = JSON.stringify(done ?? []);
      // Gate the heartbeat on every delivery belonging to this recipient. A
      // replay after all are done must not clear a subsequent task or blocker.
      const guard = done ? `AND EXISTS (
        SELECT 1 FROM room_delivery WHERE reader=? AND message IN (SELECT value FROM json_each(?))
        AND addressed=1 AND read_at IS NOT NULL AND state IN ('delivered','started','done')
        GROUP BY reader HAVING count(*)=? AND count(*) FILTER (WHERE state<>'done')>0)` : '';
      const ownerWait = /^オーナー確認[：:]/u.test(work.blocker?.trimStart() ?? '');
      const stopping = scope?.repeatedWait || work.finished || ownerWait;
      const signal = scope && work.signal_role ? {
        sql: `INSERT INTO mission_signals(project,role,leader,membership,mission,signal,progress,evidence,need,reported,percent,target)
          SELECT l.project,l.role,l.leader,m.joined,r.mission,?,?,?,?,?,?,?
          FROM board_leads l JOIN board_members m ON m.project=l.project AND m.role=l.role AND m.agent=l.leader
          JOIN board_roles r ON r.project=l.project AND r.role=l.role
          WHERE l.project=? AND l.role=? AND l.leader=? AND m.actor=? AND m.session_id=?
          AND length(trim(r.mission))>0 AND l.leader NOT IN (SELECT agent FROM retired_agents) ${guard} RETURNING id,role,signal,reported,percent`,
        params:[work.signal!,work.progress!,work.evidence!,work.need ?? null,now(),work.percent ?? null,work.target ?? null,scope.roomKey,work.signal_role,agent,scope.actor,scope.session,...(done ? [agent,ids,done.length] : [])],
      } : null;
      const results = await db.batch([...signal ? [signal] : [], {
        sql: `UPDATE agent_tags SET
          task=CASE WHEN finished THEN NULL ELSE coalesce(new_task, task) END,
          topic=CASE
            WHEN clear_topic THEN NULL
            WHEN question IS NOT NULL AND (question IS NOT blocker OR changed) THEN ?
            WHEN changed THEN NULL ELSE topic END,
          blocker=CASE WHEN clear_topic THEN NULL WHEN changed THEN question ELSE coalesce(question,blocker) END,
          last_check=?, status=CASE WHEN ? AND substr(status,1,1)=char(10) THEN ? ELSE coalesce(?,status) END, next_check=coalesce(?,next_check)
          FROM (SELECT id AS target, ? AS finished, ? AS clear_topic, ? AS question,
            ? AS new_task, coalesce(?,task) IS NOT task AS changed FROM agent_tags WHERE id=?)
          WHERE id=target AND id NOT IN (SELECT agent FROM retired_agents) ${signal ? "AND changes()=1" : ""} ${guard} RETURNING id`,
        params: [crypto.randomUUID(),now(),Number(!!(work.task || work.blocker || work.finished)),report,report,nextCheck ?? null,Number(!!work.finished),
          Number(!!(work.finished || work.resolved)),work.blocker ?? null,work.task ?? null,work.task ?? null,agent,
          ...(done ? [agent,ids,done.length] : [])],
      }, unreadCounts(agent), ...done ? [{
        // The intervening SELECT leaves changes() from the heartbeat intact.
        sql: `UPDATE room_delivery SET state='done',expected=NULL WHERE changes()=1
          AND reader=? AND message IN (SELECT value FROM json_each(?)) AND state IN ('delivered','started')`,
        params:[agent,ids],
      },{
        sql: `SELECT count(*) AS completed FROM room_delivery WHERE reader=? AND state='done'
          AND addressed=1 AND read_at IS NOT NULL AND message IN (SELECT value FROM json_each(?))
          AND reader NOT IN (SELECT agent FROM retired_agents)`,
        params:[agent,ids],
      }] : [], ...stopping ? [{
        // Look after any completions. An unread delivery takes precedence.
        sql: `SELECT d.message,d.state,d.expected,m.urgency FROM room_delivery d JOIN room_messages m ON m.id=d.message
          WHERE d.reader=? AND d.addressed=1 AND d.read_at IS NOT NULL
          AND d.state IN ('delivered','started') AND m.kind='request'
          ORDER BY d.state='delivered' DESC,m.urgency='now' DESC,
            CASE WHEN d.state='started' AND d.expected<? THEN d.expected END ASC NULLS LAST,d.message LIMIT 1`,
        params:[agent,now()],
      }] : []]);
      const [heartbeat,counts,,verified] = signal ? results.slice(1) : results;
      if (signal && !done && !results[0].rows.length)
        throw new PolylinedbError('staffing_conflict','Signal requires a current lead session and a mission.',409);
      // A completed request can be replayed without inserting another report.
      const saved = signal && results[0].rows[0];
      const state = {...summary(counts.rows[0], !!(stopping || work.at_break)),
        ...(saved ? {saved_signal:saved} : {})};
      const candidate = stopping && heartbeat.rows.length && !state.unread ? results.at(-1)?.rows[0] : undefined;
      const tryAlternative = (ownerWait || scope?.repeatedWait) && candidate?.state==='started'
        && candidate.urgency!=='now' && Number(candidate.expected)>now();
      const issue = scope && stopping && heartbeat.rows.length && !state.unread && (!candidate || tryAlternative) ? await readyForRole(db,scope) : undefined;
      const next = issue ? {...state,next:'work',issue} : candidate ? {...state,next:'work',request:candidate.message} : state;
      if (done) {
        if (verified.rows[0].completed !== done.length) {
          throw new PolylinedbError('request_conflict','Check that every request is addressed to you, read and not declined.',409);
        }
        return {...next,done_messages:done};
      }
      if (!heartbeat.rows.length) throw new Error('Unknown agent');
      return next;
    },

    async reopen(message:number) {
      // A reader whose conversation was compacted has lost what the inbox gave it once.
      // An unread delivery stays hidden, so that only the inbox page writes a receipt.
      const [messages,counts]=await db.batch([{
        sql:`SELECT m.id,m.room,m.topic,m.kind,m.reply_to,
            CASE WHEN m.send_key GLOB 'board-mission:*' THEN 'Board' ELSE a.name END AS writer,m.body,m.urgency,m.sent_at,d.state,d.expected
          FROM room_delivery d JOIN room_messages m ON m.id=d.message JOIN agent_tags a ON a.id=m.writer
          WHERE d.reader=? AND d.message=? AND d.read_at IS NOT NULL`,
        params:[agent,message],
      },unreadCounts(agent)]);
      return {messages:messages.rows.map(({state,expected,...row})=>({...row,...(state ? {state} : {}),...(expected ? {expected} : {})})),...summary(counts.rows[0],true)};
    },

    async inbox(addressed = true, urgentOnly = false) {
      // Both statements see the same page inside one atomic batch.
      const fields = `m.id,m.room,m.topic,m.kind,m.reply_to,CASE WHEN m.send_key GLOB 'board-mission:*' THEN 'Board' ELSE (SELECT name FROM agent_tags WHERE id=m.writer) END AS writer,m.body,m.urgency,m.sent_at`;
      const [messages, , counts] = await db.batch([{
        sql: page(urgentOnly, addressed ? fields : fields+', '+immediate+' AS full_body'),
        params: [agent, Number(addressed)],
      }, {
        sql: `UPDATE room_delivery SET read_at = ? WHERE reader = ? AND message IN (${page(urgentOnly)})`,
        params: [now(), agent, agent, Number(addressed)],
      }, unreadCounts(agent)]);
      if (!addressed) {
        const previews = messages.rows.map(({full_body,...message})=>{
          if (full_body) return message;
          const {id,room,writer,body,kind,urgency,reply_to} = message;
          const line=String(body).trimStart().split(/[\r\n\u2028\u2029]/u,1)[0];
          const preview=Array.from(line).slice(0,80).join('');
          return {id,room,writer,kind,urgency,reply_to,preview,...(preview!==body ? {truncated:true} : {})};
        });
        return {messages:previews,...summary(counts.rows[0],true)};
      }
      return { messages: messages.rows, ...summary(counts.rows[0], !urgentOnly) };
    },
  };
}
