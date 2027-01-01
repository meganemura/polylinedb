import type { SqlExecutor } from '../store/sql.ts';
import { PolylinedbError } from '../store/errors.ts';

export type Cause = { name:string; count:number; freed?:number };
export type Branch = { path?:string[]; hypotheses?:string[] };
type Counts = { causes?:Cause[]; value?:number; numerator?:number; denominator?:number; reason?:string };
const invalid = (message:string):never => { throw new PolylinedbError('invalid_input',message,400); };

export function treeReady(metric:Record<string,unknown>) {
  if (!Object.hasOwn(metric,'tree')) throw new PolylinedbError('metrics_unavailable','Apply migrations/metric-tree.sql before recording a breakdown or arranging a metric.',409);
}

export function breakdown(metric:Record<string,unknown>,args:Counts) {
  const {causes,value,numerator,denominator}=args;
  if (!causes) return null;
  treeReady(metric);
  if (metric.observational===1) return invalid('Observational metrics have no gap to explain.');
  if (value===undefined || args.reason) return invalid('Only successful measurements can have causes.');
  let gap=value;
  if (metric.unit==='%') {
    // Budget for floating-point rounding at the inclusive 0.1-point boundary.
    const tolerance=0.1+2*100*Number.EPSILON;
    if (numerator===undefined || denominator===undefined || !Number.isSafeInteger(numerator) ||
      !Number.isSafeInteger(denominator) || denominator<=0 || numerator<0 || numerator>denominator ||
      value<0 || value>100 || Math.abs(value-100*numerator/denominator)>tolerance)
      return invalid('Percentage causes need a matching numerator and denominator.');
    gap=metric.direction==='up' ? denominator-numerator : numerator;
  } else if (metric.direction!=='down' || !Number.isSafeInteger(value) || value<0) {
    return invalid('Use causes for percentages or counts to reduce.');
  }
  const names=new Set<string>();
  let total=0;
  const rows=causes.map(({name,count,freed})=>{
    if (!name.trim() || name.trim()!==name || names.has(name)) return invalid('Give each cause a distinct nonblank name.');
    names.add(name);
    if (freed!==undefined && freed>count) return invalid('freed cannot exceed count.');
    total+=count;
    return {name,count,freed};
  });
  if (total!==gap) return invalid('Cause counts must add up to '+gap+'.');
  return JSON.stringify(rows);
}

type TreeDB = Pick<SqlExecutor,'batch'>;
type Row = Record<string,unknown>;

// Keep later evidence separate from the original immutable observation.
export async function explanations(db:TreeDB,rows:readonly Row[]) {
  const ids=rows.filter(r=>r.causes===null && r.value!==null).map(r=>r.id);
  if (!ids.length) return;
  const [extra]=await db.batch([{
    sql:`SELECT * FROM metric_explanations WHERE measurement IN (SELECT value FROM json_each(?))`,
    params:[JSON.stringify(ids)],
  }]);
  const byId=new Map(extra.rows.map(r=>[r.measurement,r]));
  for (const row of rows) {
    const added=byId.get(row.id);
    if (!added) continue;
    row.causes=added.causes;
    row.cause_evidence=added.evidence;
    row.cause_recorder=added.recorder;
    row.cause_added=added.created;
  }
}

export async function explain(db:TreeDB,metric:Row,agent:string,args:{id?:number;subject?:string;causes?:Cause[];evidence?:string},now:number) {
  treeReady(metric);
  const {id,subject='',causes,evidence}=args;
  if (!id || !causes || !evidence?.trim()) return invalid('Give the measurement id, its subject, causes and evidence.');
  const key=[id,Number(metric.id),subject];
  const [found]=await db.batch([{
    sql:'SELECT * FROM metric_values WHERE id=? AND metric=? AND subject=? AND retracted IS NULL',params:key,
  }]);
  const row=found.rows[0];
  if (!row || row.value===null || row.reason!==null || row.causes!==null)
    return invalid('Choose an active successful measurement without an original breakdown.');
  const encoded=breakdown(metric,{causes,value:Number(row.value),numerator:row.numerator as number,denominator:row.denominator as number});
  const [added,current]=await db.batch([{
    sql:`INSERT INTO metric_explanations(measurement,causes,evidence,recorder,created)
      SELECT id,?,?,?,? FROM metric_values WHERE id=? AND metric=? AND subject=? AND retracted IS NULL AND causes IS NULL
      ON CONFLICT DO NOTHING RETURNING measurement`,
    params:[encoded,evidence,agent,now,...key],
  },{
    sql:`SELECT e.causes,e.evidence FROM metric_values v JOIN metric_explanations e ON e.measurement=v.id
      WHERE v.id=? AND v.metric=? AND v.subject=? AND v.retracted IS NULL`,params:key,
  }]);
  if (current.rows[0]?.causes!==encoded || current.rows[0]?.evidence!==evidence)
    throw new PolylinedbError('metric_conflict','Measurement withdrawn or different causes already supplied.',409);
  return {id,metric:metric.name,subject,recorded:added.rows.length>0};
}
