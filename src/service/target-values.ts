import {saveTargetValues,type Sample} from '../records/index.ts';
import type { SqlExecutor } from '../records/persistence/persistence.ts';

type Mapping={metric:string;version:number};
type Source={project:string;repository:string;rename?:Mapping & {scarpFlags:string[];callFlags:string[]};coverage?:Mapping;from:number;subjects:Record<string,string>};
const switches=['infer_types','check_templates','check_tests','check_db'];
const sha=/^[a-f0-9]{40}$/;
const simple=/^[a-zA-Z0-9._-]{1,64}$/;
const validFlags=(flags:unknown):flags is string[]=>Array.isArray(flags) &&
  flags.every(flag=>typeof flag==='string' && /^--[a-z0-9-]+$/.test(flag));
const label=(s:unknown)=>typeof s==='string' && s.trim()!=='' && s.length<=160 && !/[\x00-\x1f]/.test(s);

export function renameSamples(source:Source,pin:string,lines:string,index:string,now:number) {
  const samples:Sample[]=[];
  const runs=JSON.parse(index);
  if (!Array.isArray(runs) || !sha.test(pin)) return samples;
  const known=new Map(runs.slice(0,20).map(r=>[r.run,r]));
  for (const line of lines.trim().split('\n').slice(-20)) {
    const row=JSON.parse(line),entry=known.get(row.run);
    const parsed=/^(\d{4}-\d\d-\d\d)T(\d\d)(\d\d)Z-([a-f0-9]{7})$/.exec(row.run);
    if (!entry || !parsed || !sha.test(row.sigfactory) || entry.sigfactory!==row.sigfactory ||
        !row.sigfactory.startsWith(parsed[4])) continue;
    const measured=Date.parse(parsed[1]+'T'+parsed[2]+':'+parsed[3]+':00Z');
    if (!Number.isFinite(measured) || measured<source.from || measured>now) continue;
    for (const [app,subject] of Object.entries(source.subjects)) {
      const target=row.targets?.[app],meta=entry.targets?.[app],k=target?.kpi?.everything_on;
      if (!k || !meta || meta.status!==target.status || !sha.test(meta.target_commit) ||
          target.kpi.version!==1 || JSON.stringify(k.switches)!==JSON.stringify(switches) ||
          !simple.test(target.scarp?.version??'') || !validFlags(target.scarp?.flags) ||
          JSON.stringify(target.scarp.flags)!==JSON.stringify(source.rename?.scarpFlags)) continue;
      const patch=meta.target_patch??'none';
      if (typeof patch!=='string' || !simple.test(patch)) continue;
      const calls=target.renamable_tests?.scarp_flags;
      if (calls!==undefined && (!validFlags(calls) || JSON.stringify(calls)!==JSON.stringify(source.rename?.callFlags))) continue;
      const options=['everything_on','scarp='+target.scarp.flags.join(','),'calls='+(calls?.join(',')??'unknown'),'patch='+patch].join(' ');
      if (!label(options)) continue;
      const base={subject,measured,revision:meta.target_commit,tools:'sigfactory '+row.sigfactory+' scarp '+target.scarp.version,
        options,evidence:`https://github.com/${source.repository}/blob/${pin}/kpi.jsonl ${row.run} ${app} everything_on free_renamable (may include conditional permissions)`};
      const reason=k.reasons?.share_of_free;
      if (target.status!==0 || reason) {
        if (k.share_of_free===null && label(reason)) samples.push({...base,reason});
        continue;
      }
      // The ordinary rename run can succeed while the test-inclusive run loses verdicts.
      const checked=meta.renamable_tests;
      if (!calls || k.tydy_failed!==0 || checked?.status!==0 || checked.tydy_failed!==0 ||
          checked.asked!==k.methods || checked.fixed_names!==k.fixed_names ||
          checked.free_renamable!==k.free_renamable) continue;
      const numerator=k.free_renamable,denominator=checked.asked-k.fixed_names;
      if (![numerator,k.methods,k.fixed_names].every(n=>Number.isSafeInteger(n)&&n>=0) ||
          denominator<=0 || numerator>denominator || !Number.isFinite(k.share_of_free) ||
          Math.abs(k.share_of_free-numerator/denominator)>0.000051) continue;
      samples.push({...base,numerator,denominator,value:100*numerator/denominator,
        evidence:base.evidence+' asked='+checked.asked+' fixed_names='+k.fixed_names+' tydy_failed=0'});
    }
  }
  return samples;
}

export function coverageSamples(source:Source,pin:string,lines:string,now:number) {
  const samples:Sample[]=[];
  for (const line of lines.trim().split('\n').slice(-100)) {
    const row=JSON.parse(line),v=row.value_coverage;
    if (!v || v.infer_types!==true || v.check_tests!==true || !Object.hasOwn(source.subjects,row.target) ||
        !sha.test(row.pin) || !sha.test(row.sha) || typeof v.measured_at!=='string' ||
        !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(v.measured_at)) continue;
    const measured=Date.parse(v.measured_at);
    if (!Number.isFinite(measured) || measured<source.from || measured>now) continue;
    const versions=Object.entries(row.versions??{});
    if (!versions.length || !versions.every(([k,x])=>simple.test(k)&&typeof x==='string'&&simple.test(x))) continue;
    const tools='sigfactory '+row.sha+' '+versions.map(([k,x])=>k+' '+x).join(' ');
    const patch=row.patch??'none';
    if (!label(tools) || !simple.test(patch)) continue;
    const base={subject:source.subjects[row.target],measured,revision:row.pin,tools,
      options:'infer_types check_tests patch='+patch,
      evidence:`https://github.com/${source.repository}/blob/${pin}/generation.jsonl ${row.target} ${v.measured_at} value_coverage`};
    if (v.reason!==undefined) {
      if (v.percentage===undefined && ['unsupported','stats_failed','file_count_mismatch','unread_files','no_places'].includes(v.reason))
        samples.push({...base,reason:v.reason});
      continue;
    }
    if (![v.total,v.typed,v.files,v.templates_left_out].every(n=>Number.isSafeInteger(n)&&n>=0) ||
        !v.total || !v.files || v.unread!==0 || v.typed>v.total ||
        Number(BigInt(v.typed)*10000n/BigInt(v.total))/100!==v.percentage) continue;
    samples.push({...base,value:v.percentage,numerator:v.typed,denominator:v.total,
      evidence:base.evidence+' files='+v.files+' templates_left_out='+v.templates_left_out});
  }
  return samples;
}

export async function collectTargetValues(db:Pick<SqlExecutor,'batch'>,config:string,request=fetch,now=Date.now()) {
  const source:Source=JSON.parse(config);
  const repo=source.repository;
  const mappings=[source.rename,source.coverage].filter((v):v is Mapping=>!!v);
  if ((source.rename && (!validFlags(source.rename.scarpFlags) || !validFlags(source.rename.callFlags))) || !label(source.project) || !mappings.length || mappings.some(v=>!label(v.metric)||!Number.isSafeInteger(v.version)||v.version<1) ||
      new Set(mappings.map(v=>v.metric)).size!==mappings.length ||
      !Number.isSafeInteger(source.from) || source.from<1 || typeof repo!=='string' ||
      !/^[a-z0-9][a-z0-9-]*\/[a-z0-9_.-]+$/i.test(repo) || /\/\.{1,2}$/.test(repo) ||
      !source.subjects || typeof source.subjects!=='object' || Array.isArray(source.subjects) ||
      Object.keys(source.subjects).length>10 || Object.entries(source.subjects).some(([key,v])=>!simple.test(key)||!label(v)) ||
      new Set(Object.values(source.subjects)).size!==Object.keys(source.subjects).length) throw Error('Invalid metric source');
  const read=async(url:string)=>{
    const response=await request(url,{redirect:'manual',headers:{'User-Agent':'polylinedb-board'},signal:AbortSignal.timeout(8000)});
    if (!response.ok) throw Error('Target source unavailable');
    return response.text();
  };
  const pin=JSON.parse(await read('https://api.github.com/repos/'+repo+'/branches/targets')).commit.sha;
  if (typeof pin!=='string' || !sha.test(pin)) throw Error('Invalid source revision');
  const base='https://raw.githubusercontent.com/'+repo+'/'+pin+'/';
  let recorded=0;
  if (source.rename) {
    const samples=renameSamples(source,pin,await read(base+'kpi.jsonl'),await read(base+'index.json'),now);
    recorded+=await saveTargetValues(db,source.project,source.rename.metric,source.rename.version,samples);
  }
  if (source.coverage) {
    const samples=coverageSamples(source,pin,await read(base+'generation.jsonl'),now);
    recorded+=await saveTargetValues(db,source.project,source.coverage.metric,source.coverage.version,samples);
  }
  return recorded;
}
