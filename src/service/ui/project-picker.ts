// The hosted picker and the Projects list use current public names. Room keys stay internal.
import type { SqlExecutor } from '../../records/persistence/persistence.ts';
import { escape } from './html.ts';

export async function projectDirectory(db: SqlExecutor) {
  const [rows] = await db.batch([{
    sql:`WITH names(name,team,closed) AS (
      SELECT current_name,1,NULL FROM room_projects
      UNION ALL SELECT project,0,min(status='closed') FROM issues GROUP BY project
    ) SELECT name,max(team) AS team,coalesce(min(closed),0) AS archived FROM names
      WHERE NOT EXISTS (SELECT 1 FROM project_moves WHERE project=name)
      GROUP BY name ORDER BY archived,name`,params:[],
  }]);
  return rows.rows.map(r=>({name:String(r.name),team:!!r.team,archived:!!r.archived}));
}

export function projectPicker(projects:Awaited<ReturnType<typeof projectDirectory>>,current:string,tab:'board'|'rooms'|'projects'|'today',manage:boolean,query?:URLSearchParams) {
  const links = (archived:boolean) => projects.filter(p=>p.archived===archived).map(({name})=>
    `<a href="/ui/${tab}?project=${encodeURIComponent(name)}"${name===current?' aria-current="page"':''}>${escape(name)}</a>`).join('');
  const closed = links(true);
  const action = '/ui/board?project='+encodeURIComponent(current);
  const link = (key:string,label:string) =>
    `<a href="${action}&amp;${key}=${key==='q'?'#glossary':'1'}"${query?.has(key)?' aria-current="page"':''}>${label}</a>`;
  const resources = projects.some(p=>p.name===current && p.team)
    ? `<nav class="context-links" aria-label="資料"><p>資料</p>${link('records','組織の記録')}${manage?link('capabilities','起動・呼び起こし一覧'):''}${link('q','用語集')}</nav>` : '';
  return resources+`<details class="project-picker"><summary>プロジェクト <strong>${escape(current)}</strong></summary>
    <nav class="context-links" aria-label="プロジェクト">${links(false)}
    ${closed?`<details><summary>完了済み</summary>${closed}</details>`:''}</nav></details>`;
}
