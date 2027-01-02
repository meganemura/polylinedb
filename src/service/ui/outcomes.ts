/** Outcomes: the goal and its metrics as one tree. Before a project registers a metric, what its departments report. */
import type { SqlExecutor } from '../../records/persistence/persistence.ts';
import { missionParts, missionBlock, missionDetails, missionStyles } from './mission.ts';
import { metricsBlock, metricsNote, metricsStyles } from './metrics.ts';
import { standingsBlock, standingsStyles } from './standings.ts';
import { mergedBlock, mergedStyles } from './merged.ts';
import { followedMetrics, mergedPullCounts } from '../../records/index.ts';
import { knownIssues, linkText } from './links.ts';
import { readReports } from './reports.ts';
import { crew, type visualBoard } from './roster.ts';
import { document, escape, fullTime, zoneLabel, type Viewer } from './html.ts';

type Metrics=NonNullable<Awaited<ReturnType<typeof followedMetrics>>>;
/** Nothing follows the tree. What departments report and merge stands on their own pages. */
async function metricsPage(db:SqlExecutor,viewer:Viewer,key:string,current:string,metrics:Metrics) {
  const {now,zone}=viewer;
  const [top]=await db.batch([{sql:'SELECT mission FROM board_roles WHERE project=? AND parent IS NULL ORDER BY role LIMIT 1',params:[key]}]);
  // The first line of the top mission is what the project is for.
  const purpose=missionParts(top!.rows[0]?.mission).lead;
  return document({title:'Outcomes',viewer,tab:'today',counts:{today:0,stuck:0},
    body:`<style>${standingsStyles}</style><div class="outcomes" lang="ja"><header><h1>Outcomes</h1></header>
      ${purpose ? '<p class="purpose">'+escape(purpose)+'</p>' : ''}${standingsBlock(metrics,{zone,now:now*1000,action:'/ui/board?project='+encodeURIComponent(current),manage:!!viewer.roomsAvailable})}</div>`,
    footer:escape(zoneLabel(zone))});
}

export async function outcomePage(db:SqlExecutor,viewer:Viewer,key:string,current:string,week:boolean,team?:Awaited<ReturnType<typeof visualBoard>>) {
  const {now,zone}=viewer;
  const followed=await followedMetrics(db,key);
  if(followed?.length) return metricsPage(db,viewer,key,current,followed);
  const {groups,roles,estimate}=await readReports(db,key,{now,zone,week,compare:week?7:1});
  const [issues,note,merged]=await Promise.all([knownIssues(db,[...groups.values()].flat().map(r=>String(r.evidence))),metricsNote(db,current),mergedPullCounts(db,key)]);
  const project=encodeURIComponent(current);
  const href='/ui/today?project='+project;
  const today=fullTime(now,zone).slice(5,10).replace('-','/');
  const board=(role:string)=>'/ui/board?project='+project+'&amp;dept='+encodeURIComponent(role);
  // One fixed order for the chart and the tree: the one in the side panel.
  // A role never moves because it reported more recently.
  const children=(parent:string|null)=>[...roles.values()].filter(r=>r.parent===parent).map(r=>String(r.role));
  const ordered=(parent:string|null):string[]=>children(parent).flatMap(role=>[role,...ordered(role)]);
  const order=ordered(null);
  const bars=order.map((role,index)=>{
    const {sign,percent,note,last}=estimate(role);
    const width=percent ?? last?.percent;
    const label=role+' '+sign[1]+' '+(percent===null?'未報告 ':percent+'% ')+note;
    return `<li><a href="#outcome-${index}"><span class="bar-name"><span class="light" aria-hidden="true">${sign[0]}</span>${escape(role)}</span>
      <svg class="gauge${percent===null?' past':''}" role="img" aria-label="${escape(label)}" preserveAspectRatio="none" viewBox="0 0 100 10"><rect class="track" width="100" height="10"/>${width==null?'':`<rect class="fill" width="${width}" height="10"/>`}</svg>
      <b>${percent===null?'未報告':percent+'%'}</b><small>${escape(note)}</small></a></li>`;
  }).join('');
  function node(role:string):string {
    const rows=groups.get(role)!,{sign,percent,note,last}=estimate(role);
    const {lead,details}=missionParts(roles.get(role)!.mission);
    // A mission written as one paragraph has no short line to lead with.
    const mission=!lead ? '' : details.length || lead.length<=60 ? missionBlock(roles.get(role)!.mission)
      : '<div class="mission"><details><summary>Mission</summary>'+missionDetails([lead])+'</details></div>';
    const reports=rows.map(r=>`<div class="report">${r.current_report?'':'<small>担当・ミッション変更前</small>'}<h3>${escape(String(r.progress))}</h3><p>${linkText(String(r.evidence),issues)}</p>
      ${r.target ? '<small>100%の基準　'+escape(String(r.target))+'</small><br>' : ''}<small>報告　${escape(fullTime(Number(r.reported)/1000,zone))}</small></div>`);
    const below=children(role).map(node).join('');
    return `<li><section id="outcome-${order.indexOf(role)}"><h2><span class="sign light" aria-hidden="true">${sign[0]}</span><a href="${board(role)}">${escape(role)}</a></h2>
      <p class="standing">${roles.get(role)!.parent===null?'全体 · ':''}${sign[1]}${percent===null?'':' · <b>'+percent+'%</b>'} · ${escape(note)}</p>
      ${team ? crew(team,current,role) : ''}
      ${mission}${reports[0]??'<p>報告なし</p>'}
      ${reports.length>1?'<details class="earlier"><summary>Earlier reports · '+(reports.length-1)+'</summary>'+reports.slice(1).join('')+'</details>':''}
      ${last?.target ? '<small>前回の100%の基準　'+escape(String(last.target))+'</small>' : ''}</section>${below?'<ul>'+below+'</ul>':''}</li>`;
  }
  // The first line of the top mission is what the project is for.
  const purpose=missionParts(roles.get(children(null)[0] ?? '')?.mission).lead;
  const metrics=metricsBlock(note);
  const tree=children(null).map(node).join('');
  const tab=(seven:boolean,label:string)=>`<a href="${href}${seven?'&amp;days=7':''}"${week===seven?' aria-current="page"':''}>${label}</a>`;
  return document({title:'Outcomes',viewer,tab:'today',counts:{today:0,stuck:0},
    body:`<style>${missionStyles}${metricsStyles}${mergedStyles}</style><div class="outcomes" lang="ja"><header><h1>Outcomes</h1><nav aria-label="Period">${tab(false,'Today '+today)}${tab(true,'7 days')}</nav></header>
      ${metrics && purpose ? '<p class="purpose">'+escape(purpose)+'</p>' : ''}${metrics}
      ${tree ? `${metrics ? '<h2>Progress by department</h2>' : ''}<ul class="bars" aria-label="Progress by department">${bars}</ul>
      <p><small>達成率は各部署の自己報告です。100%の基準は部署ごとに違うので、部署どうしは比べられません。</small></p>
      ${mergedBlock(merged,{week,order,zone,href:board})}
      <ul class="outcome-tree">${tree}</ul>` : '<p>報告なし</p>'}
      </div>`,
    footer:'部署ごとの自己報告 · '+escape(zoneLabel(zone))});
}
