import type { SqlExecutor, SqlStatement } from '../store/sql.ts';
import { PolylinedbError } from '../store/errors.ts';

// A shared tag is not proof that a particular session owns the identity.
// Verify the original session and the target name in the same write.
export async function renameAgent(db: Pick<SqlExecutor,'batch'>, project: string,
  who: {actor:string;session:string}, from: string, to: string, kind: string, room: string, report: SqlStatement) {
  const [result,,settings] = await db.batch([{
    sql: `UPDATE agent_tags SET name=?
      WHERE project=? AND kind=? AND id NOT IN (SELECT agent FROM retired_agents)
        AND EXISTS(SELECT 1 FROM agent_sessions s WHERE s.project=agent_tags.project
          AND s.name=agent_tags.name AND s.actor=? AND s.session_id=?)
        AND (SELECT count(*) FROM agent_sessions s WHERE s.project=agent_tags.project AND s.name=agent_tags.name)=1
        AND EXISTS(SELECT 1 FROM room_members r WHERE r.agent=agent_tags.id AND r.room=?)
        AND ((name=? AND NOT EXISTS(SELECT 1 FROM agent_tags a WHERE a.project=agent_tags.project AND a.name=?)
          AND NOT EXISTS(SELECT 1 FROM agent_aliases a WHERE a.project=agent_tags.project AND a.name=?))
          OR (name=? AND EXISTS(SELECT 1 FROM agent_aliases a WHERE a.agent=agent_tags.id AND a.name=? AND a.destination=?)))
      RETURNING name`,
    params:[to,project,kind,who.actor,who.session,room,from,to,to,to,from,to],
  },report,{sql:'SELECT language FROM board_settings WHERE project=?',params:[project]}]);
  if (!result.rows.length) throw new PolylinedbError('agent_conflict',
    'Rename your own uniquely registered name in an existing room to an unused name.',409);
  return {agent:to,previous_name:from,kind,room,session_id:who.session,language:settings.rows[0]?.language ?? 'ja'};
}
