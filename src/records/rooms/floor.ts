/**
 * The issues of a project as they move through its departments: waiting, on the workbench, closed and not yet with the
 * users, done. It reads and decides nothing else: what a box looks like belongs to the page.
 */
import type { SqlExecutor } from '../store/sql.ts';
import { withFormerNames, departmentNames, formerLabels, slug } from './rename-role.ts';
import { metricsMissing } from './metrics.ts';
import { latestReleaseTimes } from './pulls.ts';

type DB = Pick<SqlExecutor,'batch'>;
export type Stage = 'waiting' | 'bench' | 'release' | 'done';
export type Box = {
  id: string;
  /** The start of the text, title first. */
  text: string; priority: number; stage: Stage; department: string | null;
  holder: string | null;
  /** When work on a box that is on the bench stopped, in milliseconds. Null while someone holds it. */
  stopped: number | null;
  closed: number | null;
};
export type FloorOptions = {
  /** By repository in lowercase, when its users last got a new version. A repository without a release hands a closed issue over at once. */
  released?: ReadonlyMap<string,number>;
  /** How long a done issue stays in sight. */
  doneFor?: number;
  now?: number;
};

const week = 7*86_400_000;
const repository = 'repo:';
// An issue nobody placed still names its department by a label such as role:owner-screens.
const time = (value: unknown) => value === null || value === undefined ? null : Date.parse(String(value));

/** project is the board's key and current the name its issues carry. Null while migrations/metrics.sql is missing. */
export async function floor(db: DB, project: string, current: string, {released = new Map(),doneFor = week,now = Date.now()}: FloorOptions = {}): Promise<Box[] | null> {
  // The oldest closing that can still matter: one in sight, or one that waits for the next release. An old one is read only
  // where its own repository was released before it closed, since a repository without releases for weeks would else make every
  // page read all that the others finished since. Every release asked about costs a read for each old issue, so a newer one,
  // after which no old issue closed, is left out. A pile shows no more of a closed issue than its title.
  const since = Math.min(now-doneFor,...released.values());
  const read = await withFormerNames(history=>db.batch([
    departmentNames(project,history),
    {sql:`WITH held(issue,name) AS (
        SELECT c.issue_id,s.name FROM issue_claims c JOIN memory_store_identity d ON d.singleton=1 AND d.incarnation=c.incarnation
        JOIN agent_sessions s ON s.project=? AND s.actor=c.actor AND s.session_id=c.session_id
        WHERE c.released_at IS NULL AND c.expires_at>?
      )
      SELECT coalesce(k.key,i.id) AS id,substr(i.body,1,CASE WHEN i.status='closed' THEN 200 ELSE 400 END) AS body,i.priority,i.status,i.labels_json,i.updated_at,i.closed_at,
        h.name AS holder,o.name AS placed,(SELECT m.role FROM agent_tags a JOIN board_members m ON m.project=a.project AND m.agent=a.id
          WHERE a.project=? AND a.name=h.name ORDER BY m.joined DESC LIMIT 1) AS working
      FROM issues i LEFT JOIN issue_keys k ON k.issue_id=i.id AND k.current=1 LEFT JOIN held h ON h.issue=i.id
      LEFT JOIN issue_departments p ON p.issue=i.id LEFT JOIN departments o ON o.id=p.department AND o.closed IS NULL
      WHERE i.project=? AND (i.status<>'closed' OR i.closed_at>=? OR i.closed_at>=? AND EXISTS (
        SELECT 1 FROM json_each(?) r WHERE i.closed_at>r.value AND instr(lower(i.labels_json),'"repo:'||r.key||'"')))
      ORDER BY i.priority,p.position IS NULL,p.position,i.sort_key`,params:[project,Math.floor(now/1000),project,current,
      new Date(now-doneFor).toISOString(),new Date(since).toISOString(),JSON.stringify(Object.fromEntries([...released].filter(([,last]) => last<now-doneFor).map(([name,last]) => [name,new Date(last).toISOString()])))]},
  ])).catch(error => { if (metricsMissing(error)) return null; throw error; });
  if (!read) return null;
  const [departments,rows] = read as [typeof read[number],typeof read[number]];
  const bySlug = new Map(departments.rows.map(row => [slug(String(row.name)),String(row.name)]));
  for (const [key,name] of formerLabels(departments.rows)) bySlug.set(key,name);
  return rows.rows.flatMap((row): Box[] => {
    const labels = JSON.parse(String(row.labels_json)) as string[];
    const named = labels.filter(label => label.startsWith('role:')).map(label => bySlug.get(slug(label.slice(5)))).find(name => name !== undefined);
    const department = row.placed ?? row.working ?? named ?? null;
    const closed = time(row.closed_at), holder = row.holder === null || closed !== null ? null : String(row.holder);
    const last = labels.filter(label => label.startsWith(repository)).map(label => released.get(label.slice(repository.length).toLowerCase())).find(at => at !== undefined);
    const stage: Stage = closed !== null ? last !== undefined && closed>last ? 'release' : 'done'
      : holder !== null || row.status === 'in_progress' || row.status === 'deferred' ? 'bench' : 'waiting';
    if (stage === 'done' && closed!<now-doneFor) return [];
    return [{id:String(row.id),text:String(row.body),priority:Number(row.priority),stage,
      department:department === null ? null : String(department),holder,stopped:stage === 'bench' && holder === null ? time(row.updated_at) : null,closed}];
  });
}

/** The floor as the pages show it. releases is false while no repository has a known release, so a page can tell an unknown number from a zero. */
export async function floorNow(db: DB, project: string, current: string): Promise<{ boxes: Box[]; releases: boolean } | null> {
  const released = new Map(Object.entries(await latestReleaseTimes(db,project)));
  const boxes = await floor(db,project,current,{released});
  return boxes && {boxes,releases:released.size > 0};
}
