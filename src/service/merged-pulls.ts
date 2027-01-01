// Fetch only operator-listed public repositories. No account or caller credentials.
import type { SqlExecutor } from '../records/persistence/persistence.ts';
import { saveMergedPulls, todayJst, type Merge } from '../records/index.ts';
import { ReadFailure, warnReadFailure } from './public-reads.ts';

type Pull = {number:number;updated_at:string;merged_at:string|null;base:{ref:string;repo:{full_name:string}};head:{sha:string;ref:string}};

export async function collectMergedPulls(db:Pick<SqlExecutor,'batch'>,project:string,list:string,request=fetch,now=Date.now()) {
  const repos=[...new Set(list.toLowerCase().split(',').map(s=>s.trim()))];
  if (!project.trim() || repos.some(s=>!(/^[a-z0-9][a-z0-9-]*\/[a-z0-9_.-]+$/.test(s)) || /\/\.{1,2}$/.test(s))) return false;
  const start=todayJst(now)-6*86400000;
  const rows:Merge[]=[],counted:string[]=[];
  const budget={pages:40};
  // One refused repository must not hide the others. Its last complete count stays in the store.
  for (const repository of repos) {
    try {
      rows.push(...await mergesOf(repository,start,now,budget,request));
      counted.push(repository);
    } catch (error) {
      warnReadFailure('merged_pull_collection_failed',repository,error);
    }
  }
  if (!counted.length) return false;
  await saveMergedPulls(db,project,{listed:repos,counted},rows,now);
  return counted.length===repos.length;
}

/** Every merge of one repository in the window, or a failure. Never a part of them. */
async function mergesOf(repository:string,start:number,now:number,budget:{pages:number},request:typeof fetch) {
  const rows=new Map<number,Merge>();
  // A merge updates the pull. Created order would miss old pulls merged this week.
  for (let page=1;;page++) {
    if (budget.pages--<=0) throw new ReadFailure('page_limit');
    const url=`https://api.github.com/repos/${repository}/pulls?state=closed&base=main&sort=updated&direction=desc&per_page=100&page=${page}`;
    const response=await request(url,{redirect:'manual',signal:AbortSignal.timeout(8000),
      headers:{Accept:'application/vnd.github+json','User-Agent':'polylinedb-board'}});
    if (!response.ok) throw new ReadFailure('http',response);
    const older=readPage(await response.json().catch(error=>{
      if (error instanceof SyntaxError) throw new ReadFailure('invalid',response);
      throw error;
    }));
    if (older) return [...rows.values()];
  }

  /** True when no later page can hold a merge of the window. */
  function readPage(pulls:unknown) {
    if (!Array.isArray(pulls) || pulls.length>100) throw new ReadFailure('invalid');
    let older=pulls.length<100;
    for (const pull of pulls as Pull[]) {
      const updated=Date.parse(pull?.updated_at);
      if (!Number.isFinite(updated) || !Number.isSafeInteger(pull.number) || pull.number<1 ||
          pull.base?.ref!=='main' || pull.base.repo?.full_name?.toLowerCase()!==repository) throw new ReadFailure('invalid');
      if (updated<start) older=true;
      if (pull.merged_at===null) continue;
      const merged=Date.parse(pull.merged_at);
      if (!Number.isFinite(merged) || merged>updated || !/^[0-9a-f]{40}$/.test(pull.head?.sha) ||
          typeof pull.head.ref!=='string' || !pull.head.ref) throw new ReadFailure('invalid');
      if (merged>=start && merged<=now) rows.set(pull.number,
        {repository,number:pull.number,merged,head:pull.head.sha,branch:pull.head.ref});
    }
    return older;
  }
}
