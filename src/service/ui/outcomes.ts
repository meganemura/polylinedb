import type { SqlExecutor } from '../../records/persistence/persistence.ts';
import { document, escape, fullTime, issueHref, zoneLabel, type Viewer } from './html.ts';
// The reporting date is always Japanese local time, independent of the viewer.
const oneDay=86400000;
const jstDay=(ms:number)=>Math.floor((ms+9*3600000)/oneDay);
function comparison(row:Record<string,unknown>,week:boolean) {
  if(row.percent==null) {
    if(row.last_percent==null) return '';
    const date=fullTime(Number(row.last_date)/1000,'Asia/Tokyo').slice(0,10);
    return '前回の見積もり '+Number(row.last_percent)+'%（'+date+' JST）';
  }
  const value=Number(row.percent)+'%';
  if(row.changed) return value+' · 基準を変更';
  if(row.previous==null) return value+(row.earlier_id==null?' · 初回':' · 比較対象なし');
  const gap=jstDay(Number(row.reported))-jstDay(Number(row.previous_date));
  const delta=Number(row.percent)-Number(row.previous);
  const label=gap===(week?7:1) ? (week?'7日前比':'前日比') :
    fullTime(Number(row.previous_date)/1000,'Asia/Tokyo').slice(0,10)+' 比';
  return value+' · '+label+' '+(delta>0?'+':delta<0?'−':'')+Math.abs(delta)+'pt';
}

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
  // Keep old reports in weekly history without presenting them as current.
  const [result]=await db.batch([{
    sql:`SELECT l.role,l.parent IS NULL AS top_role,s.progress,s.evidence,s.reported,s.signal,s.percent,s.target,
        earlier.id AS earlier_id,earlier.percent AS last_percent,earlier.reported AS last_date,earlier.target AS last_target,
        (s.active=1 AND s.leader IS l.leader AND s.membership IS m.joined AND s.mission IS r.mission) AS current_report,
        prev.percent AS previous,prev.reported AS previous_date,
        (prev.mission<>s.mission OR prev.target<>s.target OR earlier.mission<>s.mission OR earlier.target<>s.target
          OR EXISTS(SELECT 1 FROM mission_signals mid WHERE mid.project=l.project AND mid.role=l.role
            AND mid.percent IS NOT NULL AND mid.id>prev.id AND mid.id<s.id
            AND (mid.mission<>s.mission OR mid.target<>s.target))) AS changed
      FROM board_leads l JOIN board_roles r ON r.project=l.project AND r.role=l.role
      LEFT JOIN current_managers m ON m.project=l.project AND m.role=l.role
      LEFT JOIN mission_signals s ON s.project=l.project AND s.role=l.role
        AND (?=1 OR (s.active=1 AND s.leader=l.leader AND s.membership=m.joined AND s.mission=r.mission))
        AND s.reported>=? AND s.reported<?
      LEFT JOIN mission_signals prev ON s.percent IS NOT NULL AND prev.id=(
        SELECT p.id FROM mission_signals p
        WHERE p.project=l.project AND p.role=l.role AND p.percent IS NOT NULL
          AND p.reported < (CAST((s.reported+32400000)/86400000 AS INTEGER)-?)*86400000-32400000
        ORDER BY p.reported DESC,p.id DESC LIMIT 1)
      LEFT JOIN mission_signals earlier ON earlier.id=(
        SELECT p.id FROM mission_signals p
        WHERE p.project=l.project AND p.role=l.role AND p.percent IS NOT NULL AND p.id<s.id
          AND (s.percent IS NOT NULL OR (p.active=1 AND p.leader=s.leader AND p.membership=s.membership
            AND p.mission=s.mission AND p.reported<=s.reported))
        ORDER BY p.reported DESC,p.id DESC LIMIT 1)
      WHERE l.project=? ORDER BY l.role,s.reported DESC,s.id DESC`,
    params:[week?1:0,Date.parse(start)-86400000,(now+60)*1000,week?6:0,key],
  }]);
  const root=result.rows.find(row=>row.top_role)?.role;
  const groups=new Map<string,Record<string,unknown>[]>();
  for(const row of result.rows){
    const role=String(row.role);
    const rows=groups.get(role) ?? [];
    groups.set(role,rows);
    if(row.reported==null || rows.length>=(week?3:1)) continue;
    if(fullTime(Number(row.reported)/1000,zone).slice(0,10)<start) continue;
    if(!rows.some(r=>r.progress===row.progress && r.current_report===row.current_report)) rows.push(row);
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
  const cards=[...groups].sort((a,b)=>Number(b[0]===root)-Number(a[0]===root) || Number(b[1][0]?.reported??0)-Number(a[1][0]?.reported??0)).map(([role,rows])=>{
    const latest=rows.find(r=>r.current_report);
    const status=!latest?'':latest.signal==='red'?'🔴 判断待ち':latest.signal==='yellow'?'🟡 懸念あり':'🟢 継続';
    const prior=latest && latest.percent==null && latest.last_percent!=null
      ? '<small>前回の100%の基準　'+escape(String(latest.last_target))+'</small>' : '';
    const reports=rows.map(r=>`<div>${r.current_report?'':'<small>担当・ミッション変更前</small>'}<h3>${escape(String(r.progress))}</h3><p>${evidence(String(r.evidence),issues)}</p>
      ${r.target ? '<small>100%の基準　'+escape(String(r.target))+'</small><br>' : ''}<small>申告　${escape(fullTime(Number(r.reported)/1000,zone))}</small></div>`).join('');
    return `<section><h2>${role===root ? "全体 · " : ""}<a href="/ui/board?project=${project}&amp;dept=${encodeURIComponent(role)}">${escape(role)}</a><span>${latest ? comparison(latest,week) : ''} ${status}</span></h2>
      ${prior}${reports||'<p>まだ報告なし</p>'}</section>`;
  }).join('');
  const tab=(seven:boolean,label:string)=>`<a href="${href}${seven?'&amp;days=7':''}"${week===seven?' aria-current="page"':''}>${label}</a>`;
  return document({title:'成果',viewer,tab:'today',counts:{today:0,stuck:0},
    body:`<div class="outcomes" lang="ja"><header><h1>成果</h1><nav aria-label="集計期間">${tab(false,'今日 '+today)}${tab(true,'7日間')}</nav></header>
      ${cards||'<p>まだ報告なし</p>'}
      <p><a href="${href}&amp;tasks=1">判断と完了の操作一覧</a></p></div>`,
    footer:'部署ごとの自己申告 · '+escape(zoneLabel(zone))});
}
