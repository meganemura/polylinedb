// Zones belong to the stable board key. They affect rendered text only.
import { PolylinedbError } from '../../records/index.ts';
import type { SqlExecutor } from '../../records/persistence/persistence.ts';

const defaultZone = 'Asia/Tokyo';
type Store = Pick<SqlExecutor,'batch'>;

export function availableZones(): string[] {
  const supported = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : [];
  return [...new Set([defaultZone,'UTC',...supported])];
}

function valid(name: unknown): name is string {
  if (typeof name !== 'string' || name.length > 100) return false;
  if (name === defaultZone || name === 'UTC') return true;
  // A numeric offset is not a named zone. Accept supported IANA aliases too.
  if (!/^[A-Za-z][A-Za-z0-9._+-]*(?:\/[A-Za-z0-9._+-]+)+$/.test(name)) return false;
  try {
    new Intl.DateTimeFormat('en-US',{timeZone:name});
    return true;
  } catch { return false; }
}

export async function readZone(db: Store, project?: string): Promise<string> {
  if (!project) return defaultZone;
  // Local and issue-only stores need no board migrations.
  const [schema] = await db.batch([{sql:"SELECT 1 FROM sqlite_schema WHERE type='table' AND name='board_timezones'",params:[]}]);
  if (!schema.rows.length) return defaultZone;
  const [setting] = await db.batch([{
    sql:`SELECT z.zone FROM board_timezones z JOIN room_projects p USING(project)
      WHERE p.current_name=coalesce((SELECT moved_to FROM project_moves WHERE project=?),?)`,
    params:[project,project],
  }]);
  const name = setting.rows[0]?.zone;
  return valid(name) ? name : defaultZone;
}

export async function saveZone(db: Store, project: string, zone: string): Promise<void> {
  if (!valid(zone)) throw new PolylinedbError('invalid_input','Use a named time zone such as Asia/Tokyo.');
  await db.batch([{
    sql:'INSERT INTO board_timezones(project,zone) VALUES (?,?) ON CONFLICT(project) DO UPDATE SET zone=excluded.zone',
    params:[project,zone],
  }]);
}
