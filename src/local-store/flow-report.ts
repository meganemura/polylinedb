// Read a consistent SQLite snapshot. No issue bodies, actors or claim proofs leave the store.
import type { DatabaseSync } from 'node:sqlite';
import { projectWorklistIds } from '../records/persistence/persistence.ts';

import { myTaskLabel, PolylinedbError } from '../records/index.ts';

export type FlowSample = { id:string; seconds:number };
function durations(samples: FlowSample[]) {
  samples.sort((a,b)=>a.seconds-b.seconds || a.id.localeCompare(b.id));
  const n = samples.length;
  const mid = Math.floor(n/2);
  return {count:n,median_seconds:n ? (samples[mid].seconds+samples[Math.floor((n-1)/2)].seconds)/2 : null,
    p90_seconds:n ? samples[Math.ceil(n*0.9)-1].seconds : null,samples};
}

export type ReadyObservation = { observed:number; count:number; ids:string[] };

// Retained events cannot reconstruct an earlier worklist. Read only explicit
// observations, ignoring any embedded history and unrelated fields.
export function readyHistory(project:string,from:number,until:number,inputs:readonly unknown[]) {
  const samples = new Map<number,ReadyObservation>();
  for (const input of inputs) {
    const row = input as {project?:unknown;ready_snapshot?:ReadyObservation} | null;
    const sample = row?.ready_snapshot;
    if (row?.project!==project || !sample || !Number.isSafeInteger(sample.observed) || sample.observed<0 ||
        !Array.isArray(sample.ids) || sample.ids.some(id=>typeof id!=='string' || !id.trim()) ||
        sample.count!==sample.ids.length || new Set(sample.ids).size!==sample.count)
      throw new PolylinedbError('invalid_input','Expected a saved flow report for this project with distinct ready IDs',400);
    const {observed,count}=sample;
    if (observed<from || observed>=until) continue;
    const ids=[...sample.ids].sort();
    const prior=samples.get(observed);
    if (prior && (prior.count!==count || prior.ids.some((id,i)=>id!==ids[i])))
      throw new PolylinedbError('invalid_input','Conflicting ready snapshots at '+observed,400);
    samples.set(observed,{observed,count,ids});
  }
  return [...samples.values()].sort((a,b)=>a.observed-b.observed);
}

export function reportDatabase(db:DatabaseSync, project:string, from:number, until:number, saved:readonly unknown[]=[]) {
  if (!project.trim() || !Number.isSafeInteger(from) || !Number.isSafeInteger(until) ||
    from<0 || until<=from || until>Math.floor(Date.now()/1000))
    throw new Error('Expected a project and a past half-open window in Unix seconds');
  const history=readyHistory(project,from,until,saved);
  // Anchor lease expiration to the first read of the same SQLite snapshot.
  const clock=db.prepare('SELECT unixepoch() observed FROM memory_store_identity WHERE singleton=1').get();
  if (!clock) throw new Error('Expected the store identity');
  const observed=Number(clock.observed);
  // Apply today's owner-only boundary to all intervals, including saved observations.
  const own = new Set(db.prepare(`SELECT id FROM issues WHERE project=? AND EXISTS
    (SELECT 1 FROM json_each(issues.labels_json) WHERE value=?)`).all(project,myTaskLabel).map(row=>String(row.id)));
  const ready_history=history.map(({observed,ids})=>{
    const visible=ids.filter(id=>!own.has(id));
    return {observed,count:visible.length,ids:visible};
  });
  const issues = db.prepare('SELECT id,unixepoch(created_at) created,unixepoch(closed_at) closed FROM issues WHERE project=? ORDER BY id').all(project);
  const ready = db.prepare(projectWorklistIds)
    .all({project,tool:null,type:null,priority:null,label:null,after:'',state:'ready',limit:-1}).map(r=>String(r.id));
  const ready_claims = {
    active:[] as string[], never_claimed:[] as string[], invalidated:[] as string[],
    expired:[] as string[], released:[] as {id:string; released_at:number}[],
  };
  const leases=db.prepare(`SELECT j.value AS id, c.issue_id, c.incarnation=store.incarnation AS valid,
      c.released_at, c.expires_at
    FROM json_each(?) j CROSS JOIN memory_store_identity store
    LEFT JOIN issue_claims c ON c.issue_id=j.value
    WHERE store.singleton=1 ORDER BY j.key`);
  for (const row of leases.iterate(JSON.stringify(ready))) {
    const id=String(row.id);
    if (row.issue_id===null) ready_claims.never_claimed.push(id);
    else if (!row.valid) ready_claims.invalidated.push(id);
    else if (row.released_at!==null) ready_claims.released.push({id,released_at:Number(row.released_at)});
    else if (Number(row.expires_at)<=observed) ready_claims.expired.push(id);
    else ready_claims.active.push(id);
  }
  ready_claims.released.sort((a,b)=>a.released_at-b.released_at || a.id.localeCompare(b.id));
  const hours = new Map<number,string[]>();
  const first:FlowSample[]=[], completion:FlowSample[]=[], reclaim:FlowSample[]=[], waiting:FlowSample[]=[];
  const inside = (time:number)=>from<=time && time<until;
  const claims = db.prepare(`SELECT issue_id,claim_requests.created_at,outcome,incarnation,generation,session_id,claim_requests.actor FROM claim_requests JOIN issues ON issues.id=issue_id
    WHERE project=? AND outcome IN ('released','acquired') AND claim_requests.created_at<?
    ORDER BY issue_id,claim_requests.created_at,generation,revision`);
  const acquired = new Map<string,number>();
  const released = new Map<string,{at:number; session:string}>();
  const resumed:FlowSample[]=[], transferred:FlowSample[]=[];
  for (const row of claims.iterate(project,until)) {
    const id=String(row.issue_id), at=Number(row.created_at);
    if (own.has(id)) continue;
    const session=JSON.stringify([row.actor,row.session_id]), generation=Number(row.generation);
    const key=(n:number)=>JSON.stringify([id,row.incarnation,n]);
    if (row.outcome==='released') { released.set(key(generation),{at,session}); continue; }
    if (!acquired.has(id)) acquired.set(id,at);
    const prior=released.get(key(generation-1));
    if (prior && inside(at)) {
      const sample={id,seconds:at-prior.at};
      reclaim.push(sample);
      (prior.session===session ? resumed : transferred).push(sample);
    }
    released.delete(key(generation-1));
  }
  for (const issue of issues) {
    const id=String(issue.id), at=acquired.get(id);
    if (own.has(id)) continue;
    if (at!==undefined && inside(at) && issue.created!==null) first.push({id,seconds:at-Number(issue.created)});
    if (issue.closed===null || !inside(Number(issue.closed))) continue;
    const closed=Number(issue.closed), hour=closed-closed%3600;
    if (!hours.has(hour)) hours.set(hour,[]);
    hours.get(hour)!.push(id);
    if (at!==undefined && at<=closed) completion.push({id,seconds:closed-at});
  }
  const asks=db.prepare(`SELECT issue_id,unixepoch(a.created_at) start,unixepoch(a.resolved_at) finish
    FROM issue_items a JOIN issues i ON i.id=a.issue_id WHERE i.project=? AND a.kind='ask'
    ORDER BY issue_id,start`);
  let previous='',end=0;
  for (const row of asks.iterate(project)) {
    const id=String(row.issue_id);
    if (own.has(id)) continue;
    if (id!==previous) { previous=id; end=from; }
    const start=Math.max(end,Number(row.start)), finish=Math.min(until,Number(row.finish??until));
    if (finish<=start) continue;
    if (waiting.at(-1)?.id===id) waiting.at(-1)!.seconds+=finish-start;
    else waiting.push({id,seconds:finish-start});
    end=finish;
  }
  const closed_hours=[...hours].sort(([a],[b])=>a-b).map(([hour,ids])=>({hour,count:ids.length,ids}));
  return {project,from,until,closed_hours,closed_per_hour:closed_hours.reduce((sum,h)=>sum+h.count,0)*3600/(until-from),
    create_to_first_claim:durations(first),first_claim_to_close:durations(completion),release_to_reclaim:durations(reclaim),
    reclaim_by_session:{same_session:durations(resumed),new_session:durations(transferred)},
    ask_wait:{total_issue_seconds:waiting.reduce((sum,w)=>sum+w.seconds,0),...durations(waiting)},
    ready_claims,ready_history,ready_snapshot:{observed,count:ready.length,ids:ready}};
}
