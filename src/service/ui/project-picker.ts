// The hosted picker and the Projects list use current public names. Room keys stay internal.
import type { SqlExecutor } from '../../records/persistence/persistence.ts';
import { availableZones } from './zone.ts';
import { escape, japanTime, zoneLabel } from './html.ts';

/**
 * Every page shows this list, so it must not read every issue: D1 limits the rows read in a day.
 * The index (tool,project,status) gives the projects and the unfinished issues by search, and closed issues stay unread.
 * So the last change is the one of an unfinished issue or of the 20 newest. An old issue that was closed since does not move it.
 */
export async function projectDirectory(db: SqlExecutor) {
  const [rows] = await db.batch([{
    sql:`WITH RECURSIVE tools(tool) AS (
      SELECT min(tool) FROM issues
      UNION ALL SELECT (SELECT min(tool) FROM issues WHERE tool>t.tool) FROM tools t WHERE t.tool IS NOT NULL
    ), scopes(tool,project) AS (
      SELECT tool,(SELECT min(project) FROM issues WHERE tool=t.tool) FROM tools t WHERE tool IS NOT NULL
      UNION ALL SELECT s.tool,(SELECT min(project) FROM issues WHERE tool=s.tool AND project>s.project) FROM scopes s WHERE s.project IS NOT NULL
    ), counted AS (
      SELECT s.tool,s.project,count(i.id) AS unfinished,max(i.updated_at) AS updated
      FROM scopes s LEFT JOIN issues i INDEXED BY issues_scope ON i.tool=s.tool AND i.project=s.project AND i.status IN ('open','in_progress','deferred')
      WHERE s.project IS NOT NULL GROUP BY s.tool,s.project
    ), names(name,team,closed,tools,unfinished,updated) AS (
      SELECT current_name,1,NULL,NULL,0,NULL FROM room_projects
      UNION ALL SELECT project,0,sum(unfinished)=0,group_concat(tool),sum(unfinished),
        max(coalesce(max(updated),''),(SELECT max(updated_at) FROM (SELECT updated_at FROM issues WHERE project=c.project ORDER BY sort_key DESC LIMIT 20)))
        FROM counted c GROUP BY project
    ) SELECT name,max(team) AS team,coalesce(min(closed),0) AS archived,max(tools) AS tools,max(unfinished) AS unfinished,max(updated) AS updated FROM names
      WHERE NOT EXISTS (SELECT 1 FROM project_moves WHERE project=name)
      GROUP BY name ORDER BY archived,name`,params:[],
  }]);
  return rows.rows.map(r=>({name:String(r.name),team:!!r.team,archived:!!r.archived,tools:r.tools,unfinished:r.unfinished,updated:r.updated}));
}

export function projectPicker(projects:Awaited<ReturnType<typeof projectDirectory>>,current:string,tab:'board'|'rooms'|'projects'|'today'|'members',manage:boolean,query:URLSearchParams,settings:string,zone:string) {
  // Only a project with an organization has a list of agents.
  const links = (archived:boolean) => projects.filter(p=>tab!=='members' || p.team || p.name===current).sort((a,b)=>String(b.updated ?? "").localeCompare(String(a.updated ?? ""))).filter(p=>p.archived===archived).map(({name,tools,unfinished,updated})=>
    `<a href="/ui/${tab}?project=${encodeURIComponent(name)}"${name===current?' aria-current="page"':''}>${escape(name)}<small>${updated ? escape(String(tools))+" · Unfinished "+Number(unfinished)+" · "+escape(japanTime(String(updated),zone)) : "No tickets"}</small></a>`).join('');
  const closed = links(true);
  const action = '/ui/board?project='+encodeURIComponent(current);
  const link = (key:string,label:string) =>
    `<a href="${action}&amp;${key}=${key==='q'?'#glossary':'1'}"${query.has(key)?' aria-current="page"':''}>${label}</a>`;
  const resources = projects.some(p=>p.name===current && p.team)
    ? `<nav class="context-links" aria-label="Records"><h2 class="menu-heading">Records</h2>${link('records','Organization records')}${manage?link('capabilities','Start and wake'):''}${link('q','Glossary')}</nav>` : '';
  return '<div class="panel-bottom">'+resources+settings+`<div class="project-picker">
    <button type="button" aria-haspopup="dialog" commandfor="projects-modal" command="show-modal">Projects <strong>${escape(current)}</strong></button>
    <dialog id="projects-modal" aria-label="Projects" closedby="any"><div>
      <form method="dialog"><b>Projects</b><button aria-label="Close" autofocus>×</button></form>
      <nav aria-label="All projects">${links(false)}
      ${closed?'<p>Closed</p>'+closed:''}</nav></div></dialog></div></div>`;
}

export function panelSettings(current:string,manage:boolean,language:string,zone:string,editable:boolean,back:string) {
  const text = escape;
  const action = '/ui/board?project='+encodeURIComponent(current);
  const from = `<input type="hidden" name="back" value="${text(back)}">`;
  return `<details class="panel-settings"><summary>Settings <small>· ${text(zoneLabel(zone))}</small></summary><p>Chat language · ${language==='ja'?'Japanese':text(language)}</p>
  ${manage && current ? `<form method="post" action="${action}">${from}<input aria-label="Language code" name="language" size="8" maxlength="35" value="${text(language)}"><button>Save</button></form><small>Japanese ja / English en</small>` : ''}
  <p>Time zone · ${text(zone)}</p>
  ${manage && current && editable ? `<form method="post" action="${action}">${from}
    <input name="timezone" aria-label="Time zone" required autocomplete="off" spellcheck="false" list="zones" value="${text(zone)}">
    <datalist id="zones">${availableZones().map(z=>'<option value="'+text(z)+'"></option>').join('')}</datalist>
    <button>Save</button></form><small>For example Asia/Tokyo or America/New_York</small>` : ''}</details>`;
}
