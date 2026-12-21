// Says which evidence and source references another reader cannot follow, from their text and the records of the store.
// It never refuses a write and never opens what a text names: the text is data.
import type { SqlExecutor } from '../persistence/persistence.ts';

/** local_path: the text names only files of the writer's machine. missing_record: the ID names no record of this project. */
export type Unreadable = 'local_path' | 'missing_record';
type Cited = { evidence?: string | null; source_ref?: string | null };
export type Marked<T> = T & { unreadable?: Unreadable };

const machinePath = /(?:^|[\s"'`(=:,])(?:file:\/\/|~\/|\/(?:Users|home|root|tmp|private|var)\/|[A-Za-z]:\\)/;
const recordId = /^([a-z][a-z0-9]{0,15})-[mkr]?[1-9][0-9]*(?:\.[1-9][0-9]*){0,7}$/;

/** A text that also gives a link can be followed there, so its paths are not marked. */
const namesOnlyLocalFiles = (text: string | null | undefined): boolean =>
  typeof text === 'string' && machinePath.test(text) && !/https?:\/\//.test(text);

/** Adds `unreadable` to the rows whose evidence or source nobody else can follow. Other rows keep their exact shape. */
export async function markUnreadable<T extends Cited>(db: SqlExecutor, project: string, rows: readonly T[]): Promise<Marked<T>[]> {
  const cited = [...new Set(rows.flatMap(({ source_ref }) => typeof source_ref === 'string' && recordId.test(source_ref) ? [source_ref] : []))];
  const missing = new Set<string>();
  if (cited.length > 0) {
    // A prefix this store never used belongs to something else, such as adr-12, and says nothing about a record here.
    const [found] = await db.batch([{
      sql: `SELECT j.value AS ref FROM json_each(?) AS j
            WHERE (EXISTS(SELECT 1 FROM counters WHERE scope = substr(j.value, 1, instr(j.value, '-') - 1))
                OR EXISTS(SELECT 1 FROM memory_counters WHERE prefix = substr(j.value, 1, instr(j.value, '-') - 1)))
              AND NOT EXISTS(SELECT 1 FROM issues WHERE id = j.value AND project = ?)
              AND NOT EXISTS(SELECT 1 FROM issue_keys AS k JOIN issues AS i ON i.id = k.issue_id WHERE k.key = j.value AND i.project = ?)
              AND NOT EXISTS(SELECT 1 FROM memories WHERE id = j.value AND project = ?)
              AND NOT EXISTS(SELECT 1 FROM team_knowledge WHERE id = j.value AND project = ?)
              AND NOT EXISTS(SELECT 1 FROM team_requests WHERE id = j.value AND project = ?)`,
      params: [JSON.stringify(cited), project, project, project, project, project],
    }]);
    for (const row of found?.rows ?? []) missing.add(String(row.ref));
  }
  return rows.map(row => {
    const unreadable: Unreadable | undefined = namesOnlyLocalFiles(row.evidence) || namesOnlyLocalFiles(row.source_ref) ? 'local_path'
      : typeof row.source_ref === 'string' && missing.has(row.source_ref) ? 'missing_record' : undefined;
    return unreadable === undefined ? row : { ...row, unreadable };
  });
}
