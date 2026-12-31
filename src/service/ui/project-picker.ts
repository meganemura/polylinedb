// The hosted picker and the Projects list use current public names. Room keys stay internal.
import type { SqlExecutor } from '../../records/persistence/persistence.ts';
import { availableZones } from './zone.ts';
import { escape, japanTime, zoneLabel } from './html.ts';

export async function projectDirectory(db: SqlExecutor) {
  const [rows] = await db.batch([{
    sql:`WITH names(name,team,closed,tools,unfinished,updated,waiting) AS (
      SELECT current_name,1,NULL,NULL,0,NULL,0 FROM room_projects
      UNION ALL SELECT project,0,min(status='closed'),group_concat(DISTINCT tool),sum(status!='closed'),max(updated_at),
        sum(status IN ('open','in_progress') AND (
          EXISTS(SELECT 1 FROM json_each(labels_json) WHERE value IN ('owner-decision','owner-action'))
          OR EXISTS(SELECT 1 FROM issue_items WHERE issue_id=issues.id AND kind='ask' AND state='open')))
        FROM issues GROUP BY project
    ) SELECT name,max(team) AS team,coalesce(min(closed),0) AS archived,max(tools) AS tools,max(unfinished) AS unfinished,max(updated) AS updated,max(waiting) AS waiting FROM names
      WHERE NOT EXISTS (SELECT 1 FROM project_moves WHERE project=name)
      GROUP BY name ORDER BY archived,name`,params:[],
  }]);
  return rows.rows.map(r=>({name:String(r.name),team:!!r.team,archived:!!r.archived,tools:r.tools,unfinished:r.unfinished,updated:r.updated,waiting:Number(r.waiting)}));
}

export function projectPicker(projects:Awaited<ReturnType<typeof projectDirectory>>,current:string,tab:'board'|'rooms'|'projects'|'today',manage:boolean,query?:URLSearchParams,settings="",zone?:string) {
  const links = (archived:boolean) => [...projects].sort((a,b)=>String(b.updated ?? "").localeCompare(String(a.updated ?? ""))).filter(p=>p.archived===archived).map(({name,tools,unfinished,updated})=>
    `<a href="/ui/${tab}?project=${encodeURIComponent(name)}"${name===current?' aria-current="page"':''}>${escape(name)}<small>${updated ? escape(String(tools))+" · 未完了 "+Number(unfinished)+" · "+escape(japanTime(String(updated),zone)) : "チケットなし"}</small></a>`).join('');
  const closed = links(true);
  const action = '/ui/board?project='+encodeURIComponent(current);
  const link = (key:string,label:string) =>
    `<a href="${action}&amp;${key}=${key==='q'?'#glossary':'1'}"${query?.has(key)?' aria-current="page"':''}>${label}</a>`;
  const resources = projects.some(p=>p.name===current && p.team)
    ? `<nav class="context-links" aria-label="資料"><p>資料</p>${link('records','組織の記録')}${manage?link('capabilities','起動・呼び起こし一覧'):''}${link('q','用語集')}</nav>` : '';
  const count=projects.find(p=>p.name===current)?.waiting ?? 0;
  const waiting=count ? `<a class="pending-link" href="/ui/today?project=${encodeURIComponent(current)}&amp;tasks=1">判断・対応待ち <b>${count}件</b></a>` : '';
  return waiting+'<div class="panel-bottom">'+resources+settings+`<div class="project-picker">
    <button type="button" aria-haspopup="dialog" commandfor="projects-modal" command="show-modal">Projects <strong>${escape(current)}</strong></button>
    <dialog id="projects-modal" aria-label="Projects" closedby="any"><div>
      <form method="dialog"><b>Projects</b><button aria-label="閉じる" autofocus>×</button></form>
      <nav aria-label="プロジェクト">${links(false)}
      ${closed?'<p>完了済み</p>'+closed:''}</nav></div></dialog></div></div>`;
}

export function panelSettings(current:string,manage:boolean,language:string,zone:string,editable:boolean,fromRooms=false) {
  const text = escape;
  const action = '/ui/board?project='+encodeURIComponent(current)+(fromRooms?"&amp;from=rooms":"");
  return `<details class="panel-settings"><summary>設定 <small>· ${text(zoneLabel(zone))}</small></summary><p>チャット言語 · ${language==='ja'?'日本語':text(language)}</p>
  ${manage && current ? `<form method="post" action="${action}"><input aria-label="言語コード" name="language" size="8" maxlength="35" value="${text(language)}"><button>保存</button></form><small>日本語 ja ／ 英語 en</small>` : ''}
  <p>タイムゾーン · ${text(zone)}</p>
  ${manage && current && editable ? `<form method="post" action="${action}">
    <input name="timezone" aria-label="タイムゾーン" required autocomplete="off" spellcheck="false" list="zones" value="${text(zone)}">
    <datalist id="zones">${availableZones().map(z=>'<option value="'+text(z)+'"></option>').join('')}</datalist>
    <button>保存</button></form><small>例　Asia/Tokyo、America/New_York</small>` : ''}</details>`;
}
