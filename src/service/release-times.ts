import type { SqlExecutor } from '../records/persistence/persistence.ts';
import { ReadFailure, warnReadFailure } from './public-reads.ts';

export async function refreshReleaseTimes(db:Pick<SqlExecutor,'batch'>,project:string,list:string,request=fetch,now=Date.now()) {
  const retry:string[]=[];
  const published:Record<string,number>={};
  const allowed=new Set(list.toLowerCase().split(',').map(s=>s.trim()));
  // Reserve subrequests for the merge scan and individual registration refresh.
  if (allowed.size<=5) for (const repository of allowed) {
    if (!/^[a-z0-9][a-z0-9-]*\/[a-z0-9_.-]+$/.test(repository) || /\/\.{1,2}$/.test(repository)) continue;
    const endpoint='https://api.github.com/repos/'+repository+'/releases/';
    try {
      const response=await request(endpoint+'latest',{redirect:'manual',signal:AbortSignal.timeout(8000),
        headers:{Accept:'application/vnd.github+json','User-Agent':'polylinedb-board'}});
      if (!response.ok) {
        // A repository without a release answers 404 every time. That is no failure.
        if (response.status!==404) warnReadFailure('release_time_failed',repository,new ReadFailure('http',response));
        if ([403,408,429].includes(response.status) || response.status>=500) retry.push(repository);
        continue;
      }
      const release=await response.json() as {url:string;id:number;draft:boolean;prerelease:boolean;published_at:string};
      if (!release || typeof release!=='object' || typeof release.url!=='string' || typeof release.published_at!=='string' ||
          !Number.isSafeInteger(release.id) || release.id<1 || release.url.toLowerCase()!==endpoint+release.id ||
          release.draft!==false || release.prerelease!==false ||
          !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(release.published_at)) continue;
      const time=Date.parse(release.published_at);
      if (time>0 && time<=now) published[repository]=time;
    } catch (error) {
      warnReadFailure('release_time_failed',repository,error);
      retry.push(repository);
    }
  }
  // Keep the last successful check only for transient failures. The '@' key
  // cannot be a repository. Read the prior row inside the upsert so a
  // concurrent scan cannot overwrite a newer confirmation with an older one.
  await db.batch([{
    sql:`INSERT INTO release_times(project,checked_at,published) VALUES (?,?,?)
      ON CONFLICT(project) DO UPDATE SET checked_at=excluded.checked_at,
        published=json_patch(excluded.published,(
          WITH retained AS (
            SELECT p.key AS repo,p.value AS stamp,coalesce(c.value,release_times.checked_at) AS confirmed
            FROM json_each(release_times.published) p
            LEFT JOIN json_each(release_times.published) c ON c.key='@'||p.key
            WHERE p.key IN (SELECT value FROM json_each(?4))
          )
          SELECT json_group_object(key,value) FROM (
            SELECT repo AS key,stamp AS value FROM retained WHERE confirmed>=?2-3600000
            UNION ALL SELECT '@'||repo,confirmed FROM retained WHERE confirmed>=?2-3600000
          )
        ))
      WHERE excluded.checked_at>checked_at`,params:[project,now,JSON.stringify(published),JSON.stringify(retry)],
  }]);
}
