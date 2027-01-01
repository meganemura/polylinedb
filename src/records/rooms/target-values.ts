import type { SqlExecutor } from '../store/sql.ts';

export type Sample = {
  subject:string; measured:number; revision:string; tools:string; options:string; evidence:string;
} & ({value:number;numerator:number;denominator:number;reason?:never} | {reason:string;value?:never;numerator?:never;denominator?:never});

// A source can add measurements only to the operator-selected method.
// Keep retractions effective across retries, including a later rescan of the same run.
export async function saveTargetValues(db:Pick<SqlExecutor,'batch'>,project:string,name:string,version:number,samples:Sample[]) {
  if (!samples.length) return 0;
  const [result]=await db.batch([{
    sql:`INSERT INTO metric_values(metric,version,subject,measured,revision,tools,options,value,numerator,denominator,evidence,reason,recorder,created)
      SELECT m.id,?1,j.value->>'subject',j.value->>'measured',j.value->>'revision',j.value->>'tools',
        j.value->>'options',j.value->>'value',j.value->>'numerator',j.value->>'denominator',j.value->>'evidence',
        j.value->>'reason','targets',?2
      FROM metrics m JOIN json_each(?3) j
      WHERE m.project=?4 AND m.name=?5 AND m.unit='%' AND m.direction='up'
        AND (SELECT max(version) FROM metric_methods WHERE metric=m.id)=?1
        AND NOT EXISTS (SELECT 1 FROM metric_values v WHERE v.metric=m.id AND v.version=?1
          AND v.subject=j.value->>'subject' AND v.measured=j.value->>'measured' AND v.revision=j.value->>'revision')
      ON CONFLICT DO NOTHING RETURNING id`,
    params:[version,Date.now(),JSON.stringify(samples),project,name],
  }]);
  return result.rows.length;
}
