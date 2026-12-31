// Discovery reads public project descriptions, never ordinary memories or room history.
import type { SqlExecutor } from '../store/sql.ts';

function preview(value: unknown) {
  const body = typeof value === 'string' ? value : '';
  const lines = body.split(/[\r\n]+/).map(line => line.trim()).filter(Boolean);
  const heading = /^(?:Goal\s*[:：]|ゴール(?:は[、,]?|\s*[:：])|目的\s*[:：])\s*/iu;
  const first = lines.find(line => heading.test(line)) ?? lines[0] ?? '';
  const sentence = first.replace(heading,'').split(/(?<=[。！？])|(?<=[.!?])\s+|\s+(?=(?:Measure|Constraint|Repositories)\s*[:：]|関連リポジトリ)/iu)[0].trim();
  const goal = /^(?:Repositories\s*[:：]|関連リポジトリ)/iu.test(first) ? null : Array.from(sentence).slice(0,180).join('') || null;
  const repositories = new Set<string>();
  // Match only an explicitly labeled repository list, never arbitrary paths in prose.
  const list = body.match(/(?:^|[\s。])(?:Repositories\s*[:：]|関連リポジトリ(?:は|\s*[:：]))[ \t]*([^。\r\n]*)/iu)?.[1]?.split(/\.\s+/u)[0] ?? '';
  for (const entry of list.split(/[、,，;；]/u)) {
    const key = entry.trim().replace(/\.$/,'').replace(/^`([^`]+)`$/,'$1');
    if (/^[a-z0-9_-]{1,64}\/[a-z0-9_.-]{1,100}$/i.test(key)) repositories.add(key);
  }
  const names = [...repositories];
  return {goal,repositories:names.slice(0,16),...(names.length > 16 ? {more_repositories:true} : {})};
}

export async function discoverProjects(db: Pick<SqlExecutor,'batch'>, after = '') {
  const [page] = await db.batch([{
    sql:`WITH candidates(project) AS (
      SELECT current_name FROM room_projects
      UNION SELECT project FROM memories WHERE title='Project charter'
      UNION SELECT project FROM issues WHERE status<>'closed'
    )
    SELECT c.project, (SELECT body FROM memories WHERE project=c.project AND title='Project charter'
      ORDER BY updated_at DESC,id LIMIT 1) AS charter
    FROM candidates c WHERE c.project>? AND NOT EXISTS (
      SELECT 1 FROM project_moves m WHERE m.project=c.project
    ) ORDER BY c.project LIMIT 26`,
    params:[after],
  }]);
  const projects = page.rows.slice(0,25).map(row => ({project:String(row.project),...preview(row.charter)}));
  return {next:'choose_project',projects,...(page.rows.length>25 ? {next_projects_after:projects[24].project} : {})};
}
