// Zones belong to the stable board key. They affect rendered text only.
import { PolylinedbError } from '../../records/index.ts';
import type { SqlExecutor } from '../../records/persistence/persistence.ts';

export const defaultZone = 'Asia/Tokyo';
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

async function installed(db: Store) {
  // Local and issue-only stores need no board migrations.
  const [schema] = await db.batch([{sql:"SELECT 1 FROM sqlite_schema WHERE type='table' AND name='board_timezones'",params:[]}]);
  return schema.rows.length > 0;
}

// Start alongside the issue reads. An assigned key may differ from the stored ID.
export async function issueZone(db: Store, key: string): Promise<string> {
  if (!await installed(db)) return defaultZone;
  const [setting] = await db.batch([{
    sql:`SELECT z.zone FROM issues i JOIN room_projects p ON p.current_name=i.project
      JOIN board_timezones z ON z.project=p.project
      WHERE i.id=coalesce((SELECT issue_id FROM issue_keys WHERE key=?),?)`,
    params:[key,key],
  }]);
  const name = setting.rows[0]?.zone;
  return valid(name) ? name : defaultZone;
}

export async function readZone(db: Store, project?: string): Promise<string> {
  return (await zoneSetting(db,project)).zone;
}

export async function zoneSetting(db: Store, project?: string) {
  if (!project || !await installed(db)) return {zone:defaultZone,editable:false};
  const [setting] = await db.batch([{
    sql:`SELECT z.zone FROM board_timezones z JOIN room_projects p USING(project)
      WHERE p.current_name=coalesce((SELECT moved_to FROM project_moves WHERE project=?),?)`,
    params:[project,project],
  }]);
  const name = setting.rows[0]?.zone;
  return {zone:valid(name) ? name : defaultZone,editable:true};
}

export async function saveZone(db: Store, project: string, zone: string): Promise<void> {
  if (!await installed(db)) throw new PolylinedbError('invalid_input','Time zone settings are unavailable.');
  if (!valid(zone)) throw new PolylinedbError('invalid_input','Use a named time zone such as Asia/Tokyo.');
  await db.batch([{
    sql:'INSERT INTO board_timezones(project,zone) VALUES (?,?) ON CONFLICT(project) DO UPDATE SET zone=excluded.zone',
    params:[project,zone],
  }]);
}
