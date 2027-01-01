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
