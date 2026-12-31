import type { SqlExecutor } from '../../records/persistence/persistence.ts';
import { document, escape, fullTime, issueHref, zoneLabel, type Viewer } from './html.ts';

// Use calendar dates in the board's time zone, including clock changes.
export function firstDay(now:number,zone:string|undefined,week:boolean) {
  const day=fullTime(now,zone).slice(0,10);
  return week ? new Date(Date.parse(day)-6*86400000).toISOString().slice(0,10) : day;
}

function evidence(value:string,issues:Set<string>) {
  return value.split(/(https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/[1-9]\d*\b|\b[a-z][a-z0-9]{0,15}-[1-9]\d*(?:\.\d+)*\b)/g)
    .map((part,i)=>{
      if(i%2===0) return escape(part);
      if(part.startsWith('https:')) return `<a href="${escape(part)}">PR #${part.split('/').at(-1)}</a>`;
      if(!issues.has(part)) return escape(part);
      return `<a href="${issueHref(part)}">${escape(part)}</a>`;
    }).join('');
}

export async function outcomePage(db:SqlExecutor,viewer:Viewer,key:string,current:string,week:boolean) {
  const {now,zone}=viewer;
  const start=firstDay(now,zone,week);
  // Fetch a bounded margin around midnight, then apply the board calendar.
  // Keep empty roles and exclude old leaders, assignments and missions.
  const [result]=await db.batch([{
    sql:`SELECT l.role,s.progress,s.evidence,s.reported,s.signal
      FROM board_leads l JOIN board_roles r ON r.project=l.project AND r.role=l.role
      LEFT JOIN current_managers m ON m.project=l.project AND m.role=l.role
      LEFT JOIN mission_signals s ON s.project=l.project AND s.role=l.role
        AND s.active=1 AND s.leader=l.leader AND s.membership=m.joined AND s.mission=r.mission
        AND s.reported>=? AND s.reported<?
      WHERE l.project=? ORDER BY l.role,s.reported DESC,s.id DESC`,
    params:[Date.parse(start)-86400000,(now+60)*1000,key],
  }]);
  const groups=new Map<string,Record<string,unknown>[]>();
  for(const row of result.rows){
    const role=String(row.role);
    const rows=groups.get(role) ?? [];
    groups.set(role,rows);
    if(row.reported==null || rows.length>=(week?3:1)) continue;
    if(fullTime(Number(row.reported)/1000,zone).slice(0,10)<start) continue;
    if(!rows.some(r=>r.progress===row.progress)) rows.push(row);
  }
  const candidates=[...new Set([...groups.values()].flatMap(rows=>rows.flatMap(r=>
    String(r.evidence).match(/\b[a-z][a-z0-9]{0,15}-[1-9]\d*(?:\.\d+)*\b/g) ?? [])))];
  const issues=new Set<string>();
  if(candidates.length){
    const [found]=await db.batch([{sql:'SELECT id FROM issues WHERE id IN (SELECT value FROM json_each(?))',params:[JSON.stringify(candidates)]}]);
    for(const row of found.rows) issues.add(String(row.id));
  }
  const project=encodeURIComponent(current);
  const href='/ui/today?project='+project;
  const today=fullTime(now,zone).slice(5,10).replace('-','/');
  const cards=[...groups].sort((a,b)=>Number(b[1][0]?.reported??0)-Number(a[1][0]?.reported??0)).map(([role,rows])=>{
    const latest=rows[0];
    const status=!latest?'':latest.signal==='red'?'🔴 判断待ち':latest.signal==='yellow'?'🟡 懸念あり':'🟢 継続';
    const reports=rows.map(r=>`<div><h3>${escape(String(r.progress))}</h3><p>${evidence(String(r.evidence),issues)}</p>
      <small>申告　${escape(fullTime(Number(r.reported)/1000,zone))}</small></div>`).join('');
    return `<section><h2><a href="/ui/board?project=${project}&amp;dept=${encodeURIComponent(role)}">${escape(role)}</a><span>${status}</span></h2>
      ${reports||'<p>まだ報告なし</p>'}</section>`;
  }).join('');
  const tab=(seven:boolean,label:string)=>`<a href="${href}${seven?'&amp;days=7':''}"${week===seven?' aria-current="page"':''}>${label}</a>`;
  return document({title:'成果',viewer,tab:'today',counts:{today:0,stuck:0},
    body:`<div class="outcomes" lang="ja"><header><h1>成果</h1><nav aria-label="集計期間">${tab(false,'今日 '+today)}${tab(true,'7日間')}</nav></header>
      ${cards||'<p>まだ報告なし</p>'}
      <p><a href="${href}&amp;tasks=1">判断と完了の操作一覧</a></p></div>`,
    footer:'部署ごとの自己申告 · '+escape(zoneLabel(zone))});
}
