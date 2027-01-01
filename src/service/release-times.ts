import type { SqlExecutor } from '../records/persistence/persistence.ts';

export async function refreshReleaseTimes(db:Pick<SqlExecutor,'batch'>,project:string,list:string,request=fetch,now=Date.now()) {
  const published:Record<string,number>={};
  const allowed=new Set(list.toLowerCase().split(',').map(s=>s.trim()));
  // Reserve subrequests for the merge scan and individual registration refresh.
  if (allowed.size<=5) for (const repository of allowed) {
    if (!/^[a-z0-9][a-z0-9-]*\/[a-z0-9_.-]+$/.test(repository) || /\/\.{1,2}$/.test(repository)) continue;
    const endpoint='https://api.github.com/repos/'+repository+'/releases/';
    try {
      const response=await request(endpoint+'latest',{redirect:'manual',signal:AbortSignal.timeout(8000),
        headers:{Accept:'application/vnd.github+json','User-Agent':'polylinedb-board'}});
      if (!response.ok) continue;
      const release=await response.json() as {url:string;id:number;draft:boolean;prerelease:boolean;published_at:string};
      if (!Number.isSafeInteger(release.id) || release.id<1 || release.url.toLowerCase()!==endpoint+release.id ||
          release.draft!==false || release.prerelease!==false ||
          !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(release.published_at)) continue;
      const time=Date.parse(release.published_at);
      if (time>0 && time<=now) published[repository]=time;
    } catch {
      // Leave the repository out of this snapshot and continue with its peers.
    }
  }
  await db.batch([{
    sql:`INSERT INTO release_times(project,checked_at,published) VALUES (?,?,?)
      ON CONFLICT(project) DO UPDATE SET checked_at=excluded.checked_at,published=excluded.published
      WHERE excluded.checked_at>checked_at`,params:[project,now,JSON.stringify(published)],
  }]);
}
