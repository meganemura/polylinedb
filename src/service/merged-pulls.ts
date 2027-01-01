// Fetch only operator-listed public repositories. No account or caller credentials.
import type { SqlExecutor } from '../records/persistence/persistence.ts';
import { saveMergedPulls, todayJst, type Merge } from '../records/index.ts';

type Pull = {number:number;updated_at:string;merged_at:string|null;base:{ref:string;repo:{full_name:string}};head:{sha:string;ref:string}};

export async function collectMergedPulls(db:Pick<SqlExecutor,'batch'>,project:string,list:string,request=fetch,now=Date.now()) {
  const repos=[...new Set(list.toLowerCase().split(',').map(s=>s.trim()))];
  if (!project.trim() || repos.some(s=>!(/^[a-z0-9][a-z0-9-]*\/[a-z0-9_.-]+$/.test(s)) || /\/\.{1,2}$/.test(s))) return false;
  const start=todayJst(now)-6*86400000;
  const rows=new Map<string,Merge>();
  let remaining=40;
  try {
    for (const repository of repos) {
      // A merge updates the pull. Created order would miss old pulls merged this week.
      for (let page=1;;page++) {
        if (!remaining--) throw Error('page limit');
        const url=`https://api.github.com/repos/${repository}/pulls?state=closed&base=main&sort=updated&direction=desc&per_page=100&page=${page}`;
        const response=await request(url,{redirect:'manual',signal:AbortSignal.timeout(8000),
          headers:{Accept:'application/vnd.github+json','User-Agent':'polylinedb-board'}});
        if (!response.ok) throw Error('HTTP '+response.status);
        const pulls:Pull[]=await response.json();
        if (!Array.isArray(pulls) || pulls.length>100) throw Error('invalid page');
        let older=false;
        for (const pull of pulls) {
          const updated=Date.parse(pull.updated_at);
          if (!Number.isFinite(updated) || !Number.isSafeInteger(pull.number) || pull.number<1 ||
              pull.base.ref!=='main' || pull.base.repo.full_name.toLowerCase()!==repository) throw Error('invalid pull');
          if (updated<start) older=true;
          if (pull.merged_at===null) continue;
          const merged=Date.parse(pull.merged_at);
          if (!Number.isFinite(merged) || merged>updated || !/^[0-9a-f]{40}$/.test(pull.head.sha) ||
              typeof pull.head.ref!=='string' || !pull.head.ref) throw Error('invalid merge');
          if (merged>=start && merged<=now) rows.set(repository+'#'+pull.number,
            {repository,number:pull.number,merged,head:pull.head.sha,branch:pull.head.ref});
        }
        if (older || pulls.length<100) break;
      }
    }
  } catch (error) {
    console.warn({event:'merged_pull_collection_failed',reason:error instanceof Error?error.name:'fetch'});
    return false;
  }
  await saveMergedPulls(db,project,repos,[...rows.values()],now);
  return true;
}
