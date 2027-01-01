import type { SqlExecutor } from '../store/sql.ts';

type DB = Pick<SqlExecutor,'batch'>;
const day = 86400000;
export function todayJst(now:number) {
  const offset = 9*3600000;
  return Math.floor((now+offset)/day)*day-offset;
}

export type Merge = {repository:string;number:number;merged:number;head:string;branch:string};

// A relay needs branch corroboration. A direct declaration must lead the
// comment and can only use the lease of the ticket it was posted on.
async function credits(db:DB,project:string,rows:Merge[],now:number) {
  const [comments]=await db.batch([{
    sql:`SELECT i.labels_json,c.issue_id,c.body,c.handle,c.created_at,c.created_by FROM comments c JOIN issues i ON i.id=c.issue_id
      WHERE i.project=coalesce((SELECT current_name FROM room_projects WHERE project=?),?)
      AND c.created_at>=? AND (c.body GLOB '[[]HANDOFF] *' OR c.body GLOB 'https://github.com/*/pull/*') AND c.updated_at IS NULL`,
    params:[project,project,new Date(todayJst(now)-7*day).toISOString()],
  }]);
  const merges=new Map(rows.map(m=>[m.repository+'#'+m.number,m]));
  const candidates=new Map<string,{issue:string;actor:string;name:string;at:number}|null>();
  for (const row of comments.rows) {
    const body=String(row.body);
    const match=/^(?:(\[HANDOFF\])\s+(?:([\w.-]+-\d+)\s+)?)?https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/([1-9]\d*)\s+(?:head\s+([a-f0-9]{40})\b|\(([a-f0-9]{40})\))/.exec(body);
    if (!match || body.includes('https://github.com/',match[0].length)) continue;
    const [,relay,ticket,repo,number,head,parenthesized]=match;
    const issue=relay ? ticket : String(row.issue_id),sha=head??parenthesized;
    if (!relay) {
      const labels:string[]=JSON.parse(String(row.labels_json));
      if (labels.includes('main-lock') || !labels.includes('repo:'+repo.toLowerCase())) continue;
    }
    const key=repo.toLowerCase()+'#'+number,m=merges.get(key),at=Date.parse(String(row.created_at));
    if (!m || sha!==m.head || !Number.isFinite(at) || at>=m.merged) continue;
    const name=String(row.handle??''),actor=String(row.created_by),prior=candidates.get(key);
    if (!issue || !name || (relay && !m.branch.startsWith(name+'/')) || prior===null ||
        prior && (prior.issue!==issue || prior.actor!==actor || prior.name!==name)) candidates.set(key,null);
    else candidates.set(key,{issue,actor,name,at:Math.floor(at/1000)});
  }
  return rows.map(m=>({...m,...candidates.get(m.repository+'#'+m.number)}));
}

// Reconcile the complete window of each counted repository in one batch. Older overlapping scans cannot win.
// repositories keeps when each listed one was last counted, 0 for never, so a page can say what its total lacks.
export async function saveMergedPulls(db:DB,project:string,{listed,counted}:{listed:string[];counted:string[]},rows:Merge[],now:number) {
  const evidence=await credits(db,project,rows,now);
  const current = 'EXISTS (SELECT 1 FROM merged_pull_scans WHERE project=? AND checked_at=?)';
  const statements = [{
    sql:`INSERT INTO merged_pull_scans(project,checked_at,repositories) VALUES (?,?,?)
      ON CONFLICT(project) DO UPDATE SET checked_at=excluded.checked_at,repositories=(
        SELECT json_group_object(n.key,max(n.value,coalesce(p.value,0))) FROM json_each(excluded.repositories) n
        LEFT JOIN json_each(merged_pull_scans.repositories) p ON p.key=n.key)
      WHERE excluded.checked_at>checked_at`,params:[project,now,JSON.stringify(Object.fromEntries(listed.map(name=>[name,counted.includes(name)?now:0])))],
  },{
    // Compare against the whole snapshot, including keys from later insert batches.
    sql:`DELETE FROM merged_pulls WHERE project=? AND ${current}
      AND repository NOT IN (SELECT value FROM json_each(?))
      AND (repository,number) NOT IN (SELECT value->>0,value->>1 FROM json_each(?))`,
    params:[project,project,now,JSON.stringify(listed.filter(name=>!counted.includes(name))),JSON.stringify(rows.map(m=>[m.repository,m.number]))],
  }];
  for (let i=0;i<rows.length;i+=100) statements.push({
    sql:`INSERT INTO merged_pulls(project,repository,number,merged_at,head,branch)
      SELECT ?,value->>'repository',value->>'number',value->>'merged',value->>'head',value->>'branch'
      FROM json_each(?) WHERE ${current}
      ON CONFLICT(project,repository,number) DO UPDATE SET
        merged_at=excluded.merged_at,head=excluded.head,branch=excluded.branch
      WHERE merged_at<>excluded.merged_at OR head<>excluded.head OR branch<>excluded.branch`,params:[project,JSON.stringify(rows.slice(i,i+100)),project,now],
  });
  for (let i=0;i<evidence.length;i+=100) statements.push({
    sql:`WITH evidence AS (SELECT value AS e FROM json_each(?1) WHERE value->>'issue' IS NOT NULL)
      INSERT INTO board_pulls(project,repository,number,agent,registered_name,role,registered_at,state,checked_at)
      SELECT ?2,e->>'repository',e->>'number',b.agent,e->>'name',min(b.role),?3,'merged',?3
      FROM evidence JOIN claim_requests r ON r.request_id=(
        SELECT request_id FROM claim_requests WHERE issue_id=e->>'issue' AND changed_at<=e->>'at'
          AND incarnation=(SELECT incarnation FROM memory_store_identity WHERE singleton=1)
        ORDER BY generation DESC,revision DESC LIMIT 1)
      JOIN issues i ON i.id=r.issue_id AND i.project=coalesce((SELECT current_name FROM room_projects WHERE project=?2),?2)
      JOIN agent_sessions s ON s.project=?2 AND s.actor=r.actor AND s.session_id=r.session_id AND s.name=e->>'name'
      JOIN board_members b ON b.project=s.project AND b.actor=s.actor AND b.session_id=s.session_id
      WHERE r.released_at IS NULL AND r.expires_at>e->>'at' AND r.actor=e->>'actor' AND r.agent_label=s.name
        AND EXISTS (SELECT 1 FROM merged_pull_scans WHERE project=?2 AND checked_at=?3)
      GROUP BY e HAVING count(*)=1
      ON CONFLICT(project,repository,number) DO NOTHING`,
    params:[JSON.stringify(evidence.slice(i,i+100)),project,now],
  });
  await db.batch(statements);
}

function bucket(rows: {agent:string;role:string}[]) {
  const group = (key:'agent'|'role')=>{
    const groups = new Map<string,number>();
    for (const row of rows) if (row[key]) groups.set(row[key],(groups.get(row[key])??0)+1);
    return [...groups].sort(([a],[b])=>a.localeCompare(b)).map(([name,count])=>({name,count}));
  };
  return {total:rows.length,unknown:rows.filter(r=>!r.agent).length,agents:group('agent'),roles:group('role')};
}

export async function mergedPullCounts(db:DB,project:string,now=Date.now()) {
  const start=todayJst(now);
  try {
    const [scan,pulls] = await db.batch([{
      sql:'SELECT checked_at,repositories FROM merged_pull_scans WHERE project=?',params:[project],
    },{
      sql:`SELECT m.repository,m.merged_at,a.name AS agent,b.role FROM merged_pulls m
        LEFT JOIN board_pulls b USING(project,repository,number)
        LEFT JOIN agent_tags a ON a.project=m.project AND a.id=b.agent
        WHERE m.project=? AND m.merged_at>=? AND m.merged_at<=?`,params:[project,start-6*day,now],
    }]);
    const checkedAt = Number(scan.rows[0]?.checked_at);
    // undefined: nobody collects them here. null: the newest count is from an earlier day.
    if (!checkedAt) return undefined;
    if (checkedAt<start) return null;
    const last = JSON.parse(String(scan.rows[0].repositories)) as string[]|Record<string,number>;
    // A list is the older form, written only when every repository had been counted.
    const times = Array.isArray(last) ? last.map((name):[string,number]=>[name,checkedAt]) : Object.entries(last);
    const today = new Map(times.filter(([,at])=>at>=start));
    if (!today.size) return null;
    const missing = times.filter(([,at])=>at<start).map(([name])=>name);
    const rows = pulls.rows.filter(r=>today.has(String(r.repository))).map(r=>({merged:Number(r.merged_at),agent:String(r.agent??''),role:String(r.role??'')}));
    return {checkedAt:Math.min(...today.values()),missing,today:bucket(rows.filter(r=>r.merged>=start)),week:bucket(rows)};
  } catch (error) {
    if (/no such table: (main\.)?merged_pull(s|_scans)\b/i.test(String(error))) return undefined;
    throw error;
  }
}
