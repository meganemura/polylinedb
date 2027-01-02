/** What departments reported about their own missions: the reading, the estimate beside it, and the part on a department's page. */
import type { SqlExecutor } from '../../records/persistence/persistence.ts';
import { knownIssues, linkText } from './links.ts';
import { escape, fullTime } from './html.ts';

// The reporting date is always Japanese local time, independent of the viewer.
const oneDay=86400000;
const jstDay=(ms:number)=>Math.floor((ms+9*3600000)/oneDay);
function comparison(row:Record<string,unknown>,days:number) {
  if(row.changed) return '基準変更';
  if(row.previous==null) return row.earlier_id==null?'初回':'比較なし';
  const gap=jstDay(Number(row.reported))-jstDay(Number(row.previous_date));
  const delta=Number(row.percent)-Number(row.previous);
  const label=gap===days ? (days===7?'前週比':'前日比') :
    fullTime(Number(row.previous_date)/1000,'Asia/Tokyo').slice(0,10)+' 比';
  return label+' '+(delta>0?'+':delta<0?'−':'')+Math.abs(delta)+'pt';
}

// Use calendar dates in the board's time zone, including clock changes.
export function firstDay(now:number,zone:string|undefined,week:boolean) {
  const day=fullTime(now,zone).slice(0,10);
  return week ? new Date(Date.parse(day)-6*86400000).toISOString().slice(0,10) : day;
}

type Period={now:number;zone?:string;week:boolean;compare:number;role?:string};
/** The newest reports of a day or of seven, for one role or for all. compare is how many days back the point change looks. */
export async function readReports(db:SqlExecutor,key:string,{now,zone,week,compare,role=undefined}:Period) {
  const start=firstDay(now,zone,week);
  // A department's page opens often and shows three reports, so it reads the newest ones, however many were written.
  // Only the newest active report is compared, so only it looks through the reports between.
  const one=role??null;
  const [result]=await db.batch([{
    sql:`SELECT l.role,l.parent,r.mission,s.progress,s.evidence,s.reported,s.signal,s.percent,s.target,
        earlier.id AS earlier_id,earlier.percent AS last_percent,earlier.reported AS last_date,earlier.target AS last_target,
        (s.active=1 AND s.leader IS l.leader AND s.membership IS m.joined AND s.mission IS r.mission) AS current_report,
        prev.percent AS previous,prev.reported AS previous_date,
        (prev.mission<>s.mission OR prev.target<>s.target OR earlier.mission<>s.mission OR earlier.target<>s.target
          OR (s.id=(SELECT id FROM mission_signals WHERE project=l.project AND role=l.role AND active=1 ORDER BY id DESC LIMIT 1)
            AND EXISTS(SELECT 1 FROM mission_signals mid WHERE mid.project=l.project AND mid.role=l.role
            AND mid.reported BETWEEN prev.reported AND s.reported
            AND mid.percent IS NOT NULL AND mid.id>prev.id AND mid.id<s.id
            AND (mid.mission<>s.mission OR mid.target<>s.target)))) AS changed
      FROM board_leads l JOIN board_roles r ON r.project=l.project AND r.role=l.role
      LEFT JOIN current_managers m ON m.project=l.project AND m.role=l.role
      LEFT JOIN mission_signals s ON s.project=l.project AND s.role=l.role
        AND (?=1 OR (s.active=1 AND s.leader=l.leader AND s.membership=m.joined AND s.mission=r.mission))
        AND s.reported>=? AND s.reported<?
        AND (? IS NULL OR s.id IN (SELECT id FROM (SELECT id FROM mission_signals WHERE project=? AND role=? AND active=1 ORDER BY id DESC LIMIT 20)
          UNION ALL SELECT id FROM (SELECT id FROM mission_signals WHERE project=? AND role=? AND active=0 ORDER BY id DESC LIMIT 20)))
      LEFT JOIN mission_signals prev ON s.percent IS NOT NULL AND prev.id=(
        SELECT p.id FROM mission_signals p
        WHERE p.project=l.project AND p.role=l.role AND p.percent IS NOT NULL
          AND p.reported < (CAST((s.reported+32400000)/86400000 AS INTEGER)-?)*86400000-32400000
        ORDER BY p.reported DESC,p.id DESC LIMIT 1)
      LEFT JOIN mission_signals earlier ON earlier.id=(
        SELECT p.id FROM mission_signals p
        WHERE p.project=l.project AND p.role=l.role AND p.percent IS NOT NULL AND (s.id IS NULL OR p.id<s.id)
          AND (s.id IS NULL OR s.active=0 OR s.percent IS NOT NULL OR (p.active=1 AND p.leader=s.leader AND p.membership=s.membership
            AND p.mission=s.mission AND p.reported<=s.reported))
        ORDER BY p.reported DESC,p.id DESC LIMIT 1)
      WHERE l.project=? AND (? IS NULL OR l.role=?) ORDER BY l.role,s.reported DESC,s.id DESC`,
    params:[week?1:0,Date.parse(start)-86400000,(now+60)*1000,one,key,one,key,one,compare-1,key,one,one],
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
  const day=(ms:unknown)=>fullTime(Number(ms)/1000,zone).slice(5,10).replace('-','/');
  function estimate(role:string) {
    const latest=groups.get(role)!.find(r=>r.current_report);
    const head=roles.get(role)!;
    const sign=latest?.signal==='red'?['🔴','要判断']:latest?.signal==='yellow'?['🟡','注意']:latest?['🟢','順調']:['⚪\uFE0F','未報告'];
    if(latest?.percent!=null) return {latest,sign,percent:Number(latest.percent),note:comparison(latest,compare),last:null};
    // An earlier estimate is shown as such. It never stands in for a report.
    const old=latest ?? head;
    const last=old.percent!=null && old!==latest ? {percent:Number(old.percent),date:old.reported,target:old.target}
      : old.last_percent!=null ? {percent:Number(old.last_percent),date:old.last_date,target:old.last_target} : null;
    return {latest,sign,percent:null,note:last ? '前回 '+last.percent+'%（'+day(last.date)+'）' : '達成率なし',last};
  }
  return {groups,roles,estimate};
}

const gauge=(percent:number|null,width:unknown,label:string)=>`<svg class="gauge${percent===null?' past':''}" role="img" aria-label="${escape(label)}" preserveAspectRatio="none" viewBox="0 0 100 10"><rect class="track" width="100" height="10"/>${width==null?'':`<rect class="fill" width="${width}" height="10"/>`}</svg>`;

/** What a department's page adds to the newest report: the estimate against a day and a week before, and the earlier reports. */
export async function departmentReports(db:SqlExecutor,key:string,role:string,zone:string|undefined,newest:unknown,now=Date.now()/1000) {
  const [daily,weekly]=await Promise.all([1,7].map(compare=>readReports(db,key,{now,zone,week:true,compare,role})));
  const rows=weekly!.groups.get(role) ?? [];
  if(!weekly!.roles.has(role)) return {evidence:escape,progress:'',earlier:''};
  const issues=await knownIssues(db,[String(newest ?? ''),...rows.map(r=>String(r.evidence))]);
  const evidence=(value:string)=>linkText(value,issues);
  const {latest,percent,note,last}=daily!.estimate(role);
  const changes=[...new Set([note,percent===null ? note : weekly!.estimate(role).note])].filter((one,index)=>!index || one!=='比較なし').join(' · ');
  const target=latest?.target ?? last?.target;
  const progress=percent===null && !last ? '' : `<div class="estimate"><h3>達成率 <b>${percent===null?'未報告':percent+'%'}</b> <small>${escape(changes)}</small></h3>
    ${gauge(percent,percent ?? last?.percent,role+' '+(percent===null?'未報告 ':percent+'% ')+changes)}
    ${target ? `<p><small>${percent===null?'前回の':''}100%の基準　${escape(String(target))}</small></p>` : ''}
    <small>部署の自己報告です。100%の基準は部署ごとに違うので、部署どうしは比べられません。</small></div>`;
  const past=rows.filter(r=>r!==weekly!.estimate(role).latest).map(r=>`<li>${r.current_report?'':'<small>担当・ミッション変更前</small> '}<b>${escape(String(r.progress))}</b>${r.percent==null?'':' '+Number(r.percent)+'%'}
    <p>${evidence(String(r.evidence))}</p>${r.target ? '<small>100%の基準　'+escape(String(r.target))+'</small>' : ''}<small>報告　${escape(fullTime(Number(r.reported)/1000,zone))}</small></li>`).join('');
  return {evidence,progress,earlier:past ? `<details class="earlier-reports"><summary>7日以内の前の報告 · ${past.split('<li>').length-1}</summary><ul>${past}</ul></details>` : ''};
}

export const reportStyles=`
.estimate{flex-basis:100%;margin:6px 0}.estimate h3{margin:0;font-size:15px;color:var(--ink)}.estimate h3 b{font-size:20px}.estimate h3 small{display:inline;margin-left:6px;font-weight:400}
.estimate .gauge{display:block;width:100%;max-width:420px;height:12px;margin:6px 0;border-radius:6px;overflow:hidden}.estimate .track{fill:var(--hair)}.estimate .fill{fill:var(--agents)}.estimate .past .fill{opacity:.35}
.earlier-reports{flex-basis:100%;margin:6px 0}.earlier-reports ul{list-style:none;margin:0;padding:0}.earlier-reports li{padding:8px 0;border-top:1px solid var(--hair);overflow-wrap:anywhere}
`;
