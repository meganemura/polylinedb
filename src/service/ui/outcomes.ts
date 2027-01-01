import type { SqlExecutor } from '../../records/persistence/persistence.ts';
import { missionParts, missionBlock, missionDetails, missionStyles } from './mission.ts';
import { metricsBlock, metricsNote, metricsStyles } from './metrics.ts';
import { standingsBlock, standingsStyles } from './standings.ts';
import { mergedBlock, mergedStyles } from './merged.ts';
import { followedMetrics, mergedPullCounts } from '../../records/index.ts';
import { knownIssues, linkText } from './links.ts';
import { crew, type visualBoard } from './roster.ts';
import { document, escape, fullTime, zoneLabel, type Viewer } from './html.ts';
// The reporting date is always Japanese local time, independent of the viewer.
const oneDay=86400000;
const jstDay=(ms:number)=>Math.floor((ms+9*3600000)/oneDay);
function comparison(row:Record<string,unknown>,week:boolean) {
  if(row.changed) return '基準を変更';
  if(row.previous==null) return row.earlier_id==null?'初回':'比較対象なし';
  const gap=jstDay(Number(row.reported))-jstDay(Number(row.previous_date));
  const delta=Number(row.percent)-Number(row.previous);
  const label=gap===(week?7:1) ? (week?'7日前比':'前日比') :
    fullTime(Number(row.previous_date)/1000,'Asia/Tokyo').slice(0,10)+' 比';
  return label+' '+(delta>0?'+':delta<0?'−':'')+Math.abs(delta)+'pt';
}

// Use calendar dates in the board's time zone, including clock changes.
export function firstDay(now:number,zone:string|undefined,week:boolean) {
  const day=fullTime(now,zone).slice(0,10);
  return week ? new Date(Date.parse(day)-6*86400000).toISOString().slice(0,10) : day;
}

export async function outcomePage(db:SqlExecutor,viewer:Viewer,key:string,current:string,week:boolean,team?:Awaited<ReturnType<typeof visualBoard>>) {
  const {now,zone}=viewer;
  const start=firstDay(now,zone,week);
  // Fetch a bounded margin around midnight, then apply the board calendar.
  // Keep old reports in weekly history without presenting them as current.
  const [result]=await db.batch([{
    sql:`SELECT l.role,l.parent,r.mission,s.progress,s.evidence,s.reported,s.signal,s.percent,s.target,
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
        WHERE p.project=l.project AND p.role=l.role AND p.percent IS NOT NULL AND (s.id IS NULL OR p.id<s.id)
          AND (s.id IS NULL OR s.percent IS NOT NULL OR (p.active=1 AND p.leader=s.leader AND p.membership=s.membership
            AND p.mission=s.mission AND p.reported<=s.reported))
        ORDER BY p.reported DESC,p.id DESC LIMIT 1)
      WHERE l.project=? ORDER BY l.role,s.reported DESC,s.id DESC`,
    params:[week?1:0,Date.parse(start)-86400000,(now+60)*1000,week?6:0,key],
  }]);
  const groups=new Map<string,Record<string,unknown>[]>();
  const roles=new Map<string,Record<string,unknown>>();
  for(const row of result.rows){
    const role=String(row.role);
    const rows=groups.get(role) ?? [];
    groups.set(role,rows);
    // The newest row stays at hand even when it is older than the chosen period.
    if(!roles.has(role)) roles.set(role,row);
    if(row.reported==null || rows.length>=(week?3:1)) continue;
    if(fullTime(Number(row.reported)/1000,zone).slice(0,10)<start) continue;
    if(!rows.some(r=>r.progress===row.progress && r.current_report===row.current_report)) rows.push(row);
  }
  const [issues,note,followed,merged]=await Promise.all([knownIssues(db,[...groups.values()].flat().map(r=>String(r.evidence))),metricsNote(db,current),followedMetrics(db,key),mergedPullCounts(db,key)]);
  const project=encodeURIComponent(current);
  const href='/ui/today?project='+project;
  const today=fullTime(now,zone).slice(5,10).replace('-','/');
  const board=(role:string)=>'/ui/board?project='+project+'&amp;dept='+encodeURIComponent(role);
  const day=(ms:unknown)=>fullTime(Number(ms)/1000,zone).slice(5,10).replace('-','/');
  // One fixed order for the chart and the tree: the one in the side panel.
  // A role never moves because it reported more recently.
  const children=(parent:string|null)=>[...roles.values()].filter(r=>r.parent===parent).map(r=>String(r.role));
  const ordered=(parent:string|null):string[]=>children(parent).flatMap(role=>[role,...ordered(role)]);
  function estimate(role:string) {
    const latest=groups.get(role)!.find(r=>r.current_report);
    const head=roles.get(role)!;
    const sign=latest?.signal==='red'?['🔴','判断待ち']:latest?.signal==='yellow'?['🟡','懸念あり']:latest?['🟢','継続']:['⚪\uFE0F','未申告'];
    if(latest?.percent!=null) return {latest,sign,percent:Number(latest.percent),note:comparison(latest,week),last:null};
    // An earlier estimate is shown as such. It never stands in for a report.
    const old=latest ?? head;
    const last=old.percent!=null && old!==latest ? {percent:Number(old.percent),date:old.reported,target:old.target}
      : old.last_percent!=null ? {percent:Number(old.last_percent),date:old.last_date,target:old.last_target} : null;
    return {latest,sign,percent:null,note:last ? '前回 '+last.percent+'%（'+day(last.date)+'）' : '達成率なし',last};
  }
  const order=ordered(null);
  const bars=order.map((role,index)=>{
    const {sign,percent,note,last}=estimate(role);
    const width=percent ?? last?.percent;
    const label=role+' '+sign[1]+' '+(percent===null?'未申告 ':percent+'% ')+note;
    return `<li><a href="#outcome-${index}"><span class="bar-name"><span class="light" aria-hidden="true">${sign[0]}</span>${escape(role)}</span>
      <svg class="gauge${percent===null?' past':''}" role="img" aria-label="${escape(label)}" preserveAspectRatio="none" viewBox="0 0 100 10"><rect class="track" width="100" height="10"/>${width==null?'':`<rect class="fill" width="${width}" height="10"/>`}</svg>
      <b>${percent===null?'未申告':percent+'%'}</b><small>${escape(note)}</small></a></li>`;
  }).join('');
  function node(role:string):string {
    const rows=groups.get(role)!,{sign,percent,note,last}=estimate(role);
    const {lead,details}=missionParts(roles.get(role)!.mission);
    // A mission written as one paragraph has no short line to lead with.
    const mission=!lead ? '' : details.length || lead.length<=60 ? missionBlock(roles.get(role)!.mission)
      : '<div class="mission"><details><summary>Mission</summary>'+missionDetails([lead])+'</details></div>';
    const reports=rows.map(r=>`<div class="report">${r.current_report?'':'<small>担当・ミッション変更前</small>'}<h3>${escape(String(r.progress))}</h3><p>${linkText(String(r.evidence),issues)}</p>
      ${r.target ? '<small>100%の基準　'+escape(String(r.target))+'</small><br>' : ''}<small>申告　${escape(fullTime(Number(r.reported)/1000,zone))}</small></div>`);
    const below=children(role).map(node).join('');
    return `<li><section id="outcome-${order.indexOf(role)}"><h2><span class="sign light" aria-hidden="true">${sign[0]}</span><a href="${board(role)}">${escape(role)}</a></h2>
      <p class="standing">${roles.get(role)!.parent===null?'全体 · ':''}${sign[1]}${percent===null?'':' · <b>'+percent+'%</b>'} · ${escape(note)}</p>
      ${team ? crew(team,current,role) : ''}
      ${mission}${reports[0]??'<p>まだ報告なし</p>'}
      ${reports.length>1?'<details class="earlier"><summary>Earlier reports · '+(reports.length-1)+'</summary>'+reports.slice(1).join('')+'</details>':''}
      ${last?.target ? '<small>前回の100%の基準　'+escape(String(last.target))+'</small>' : ''}</section>${below?'<ul>'+below+'</ul>':''}</li>`;
  }
  // The first line of the top mission is what the project is for.
  const purpose=missionParts(roles.get(children(null)[0] ?? '')?.mission).lead;
  // The shared note speaks only until the store holds the metrics. Two sources for one number would part.
  const metrics=followed?.length ? standingsBlock(followed,{zone,now:now*1000,action:'/ui/board?project='+project,manage:!!viewer.roomsAvailable}) : metricsBlock(note);
  const tree=children(null).map(node).join('');
  const tab=(seven:boolean,label:string)=>`<a href="${href}${seven?'&amp;days=7':''}"${week===seven?' aria-current="page"':''}>${label}</a>`;
  return document({title:'Outcomes',viewer,tab:'today',counts:{today:0,stuck:0},
    body:`<style>${missionStyles}${followed?.length ? standingsStyles : metricsStyles}${mergedStyles}</style><div class="outcomes" lang="ja"><header><h1>Outcomes</h1><nav aria-label="Period">${tab(false,'Today '+today)}${tab(true,'7 days')}</nav></header>
      ${metrics && purpose ? '<p class="purpose">'+escape(purpose)+'</p>' : ''}${metrics}
      ${tree ? `${metrics ? '<h2>Progress by department</h2>' : ''}<ul class="bars" aria-label="Progress by department">${bars}</ul>
      <p><small>達成率は各部署の自己申告です。100%の基準は部署ごとに違うので、部署どうしは比べられません。</small></p>
      ${mergedBlock(merged,{week,order,zone,href:board})}
      <ul class="outcome-tree">${tree}</ul>` : '<p>まだ報告なし</p>'}
      </div>`,
    footer:'部署ごとの自己申告 · '+escape(zoneLabel(zone))});
}
