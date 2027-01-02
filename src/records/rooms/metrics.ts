/**
 * What the departments follow: metrics, their targets and their measured values. A value belongs to a metric and never
 * to a department, so a renamed, merged or closed department changes only who looks after the number.
 * Needs migrations/metrics.sql. Without it a read answers null and a write says what is missing.
 */
import { breakdown,treeReady,explain,explanations,type Branch,type Cause } from './metric-tree.ts';
import type { SqlExecutor } from '../store/sql.ts';
import { PolylinedbError } from '../store/errors.ts';

type DB = Pick<SqlExecutor,'batch'>;
type Row = Record<string,unknown>;
type Who = { actor: string; session: string };
export type MetricArgs = Branch & {
  causes?:Cause[];
  metric?: string; role?: string; subject?: string; confirms?: string; method?: string; unit?: string; direction?: string; stale_days?: number;
  kind?: string; pair?: string; value?: number; numerator?: number; denominator?: number; measured_at?: number; revision?: string; tools?: string;
  options?: string; evidence?: string; reason?: string; id?: number; due?: number; starts_at?: number; owner_words?: string; approved_at?: number;
  from?: number; until?: number; after?: number;
};

const dayMs = 86_400_000;
const trendPoints = 40;
const historyPage = 200;
const refuse = (message: string, code = 'invalid_input', status = 400, details?: unknown): never => { throw new PolylinedbError(code,message,status,details); };

// A Worker can be live before its tables are. The missing table is the only failure that means "not here yet".
export const metricsMissing = (error: unknown) => error instanceof Error
  && /no such table: (main\.)?(departments|metrics|metric_\w+|issue_departments?\w*)\b/.test(error.message);
export async function withTables<T>(work: () => Promise<T>): Promise<T> {
  try { return await work(); } catch (error) {
    if (metricsMissing(error)) return refuse('This store has no tables for metrics and departments yet. Its owner applies migrations/metrics.sql.','metrics_unavailable',409);
    throw error;
  }
}

/** Refuses a caller who leads neither the department nor one above it. Without a department any leader passes. */
export async function requireLeader(db: DB, project: string, who: Who, role?: string) {
  const [lead] = await db.batch([{
    sql:`WITH RECURSIVE chain(role) AS (SELECT ? UNION SELECT r.parent FROM board_roles r JOIN chain ON r.role=chain.role WHERE r.project=?)
      SELECT 1 FROM current_managers c WHERE c.project=? AND c.actor=? AND c.session_id=? AND (? IS NULL OR c.role IN (SELECT role FROM chain)) LIMIT 1`,
    params:[role ?? null,project,project,who.actor,who.session,role ?? null],
  }]);
  if (!lead.rows.length) refuse(role ? 'Only the leader of this department or of one above it can do this.' : 'Only a leader can do this.','leader_required',403);
}

// Who took over a closed department in the end, since its successor may have been merged into another one too.
export const heirs = `later(former,at) AS (SELECT id,successor FROM departments WHERE project=? AND closed IS NOT NULL
  UNION SELECT later.former,d.successor FROM later JOIN departments d ON d.id=later.at WHERE d.closed IS NOT NULL),
  heirs(former,id,name) AS (SELECT later.former,d.id,d.name FROM later JOIN departments d ON d.id=later.at WHERE d.closed IS NULL)`;

export type Point = { value: number | null; measured: number; condition: string };
export type Standing = {
  causes?:Cause[]; cause_evidence?:string; cause_recorder?:string; cause_added?:number;
  /** The newest earlier breakdown of the same method, with the value it belongs to. Only where the newest value has none. */
  earlier?: { causes: Cause[]; value: number; measured: number };
  subject: string; state: 'unmeasured' | 'failed' | 'no_target' | 'met' | 'missed' | 'undecided'; stale: boolean;
  value: number | null; numerator: number | null; denominator: number | null; measured: number | null; recorder: string | null; evidence: string | null;
  reason: string | null; revision: string; tools: string; options: string; value_id: number | null;
  target: { value: number; due: number | null; words: string; approved: number; common: boolean } | null; distance: number | null; trend: Point[];
};
export type Followed = Branch & {
  name: string; confirms: string; unit: string; direction: 'up' | 'down' | 'neutral'; stale_days: number; version: number; method: string;
  departments: { role: string; kind: string; pair: string | null }[]; former: { role: string; successor: string | null } | null; subjects: Standing[];
};

const numeric = (value: unknown) => value == null ? null : Number(value);
/** Two values are joined by a line only under one condition. The tool versions are shown but are no part of it. */
const condition = (row: Row) => JSON.stringify([row.version,row.revision,row.options]);

/** Every metric of a project with its standing now, or null where the tables are missing. */
export async function followedMetrics(db: DB, project: string, now = Date.now()): Promise<Followed[] | null> {
  let reads;
  try {
    reads = await db.batch([{
      sql:`SELECT m.*,v.version,v.method FROM metrics m JOIN metric_methods v ON v.metric=m.id
        AND v.version=(SELECT max(version) FROM metric_methods WHERE metric=m.id) WHERE m.project=? ORDER BY m.id`,params:[project],
    },{
      sql:`WITH RECURSIVE ${heirs} SELECT l.metric,d.name AS role,l.kind,p.name AS pair,l.closed,s.name AS successor FROM metric_links l JOIN metrics m ON m.id=l.metric
        JOIN departments d ON d.id=l.department LEFT JOIN heirs s ON s.former=d.id LEFT JOIN metrics p ON p.id=l.pair
        WHERE m.project=? ORDER BY l.opened,l.id`,params:[project,project],
    },{
      sql:`SELECT * FROM (SELECT v.*,row_number() OVER (PARTITION BY v.metric,v.subject ORDER BY v.measured DESC,v.id DESC) AS place
        FROM metric_values v JOIN metrics m ON m.id=v.metric WHERE m.project=? AND v.retracted IS NULL) WHERE place<=? ORDER BY metric,subject,place DESC`,
      params:[project,trendPoints],
    },{
      sql:`SELECT * FROM (SELECT t.*,row_number() OVER (PARTITION BY t.metric,t.subject ORDER BY t.approved DESC,t.id DESC) AS place
        FROM metric_targets t JOIN metrics m ON m.id=t.metric WHERE m.project=? AND t.starts<=?) WHERE place=1`,params:[project,now],
    }]);
  } catch (error) { if (metricsMissing(error)) return null; throw error; }
  const [metrics,links,values,targets] = reads.map(read => read.rows) as [Row[],Row[],Row[],Row[]];
  // Rows are oldest first per subject. A backfilled current method may
  // predate the last sample of a former method.
  const versions=new Map(metrics.map(m=>[m.id,m.version]));
  const latest=new Map<string,Row>();
  for (const row of values) if (versions.get(row.metric)===row.version)
    latest.set(JSON.stringify([row.metric,row.subject]),row);
  // A metric with a place under the goal also shows an earlier breakdown while its newest value has none.
  const arranged=new Set(metrics.filter(m=>m.tree && m.observational!==1).map(m=>m.id));
  await explanations(db,[...new Set([...latest.values(),...values.filter(row=>arranged.has(row.metric) && versions.get(row.metric)===row.version)])]);
  const open = links.filter(link => link.closed === null);
  // A pair holds in both directions, whichever of the two names the other.
  const partners = (name: unknown, id: unknown) => new Set([...open.filter(link => link.metric === id && link.pair).map(link => String(link.pair)),
    ...open.filter(link => link.pair === name).map(link => String(metrics.find(metric => metric.id === link.metric)!.name))]);
  const newest = (metric: Row, subject: string) => latest.get(JSON.stringify([metric.id,subject]));
  return metrics.map(metric => {
    const own = values.filter(row => row.metric === metric.id);
    const aims = targets.filter(row => row.metric === metric.id);
    const named = [...new Set([...own,...aims].map(row => String(row.subject)))].sort();
    // A target alone for all subjects is no subject of its own once one is measured.
    const shown = named.filter(subject => subject || own.some(row => row.subject === ''));
    const subjects = (shown.length ? shown : ['']).map((subject): Standing => {
      const row = newest(metric,subject);
      // A target withdrawn for one subject leaves it without one. It does not fall back to the common target.
      const aim = aims.find(target => target.subject === subject) ?? aims.find(target => target.subject === '');
      const target = aim == null || aim.value === null ? null
        : {value:Number(aim.value),due:numeric(aim.due),words:String(aim.words),approved:Number(aim.approved),common:aim.subject === '' && subject !== ''};
      const value = numeric(row?.value);
      const before = row && !row.causes && arranged.has(metric.id) ? own.filter(one => one.subject === subject && one.version === metric.version && one.causes).at(-1) : undefined;
      const reached = value !== null && target !== null && (metric.direction === 'up' ? value >= target.value : value <= target.value);
      const unpaired = [...partners(metric.name,metric.id)].some(name => {
        const other = metrics.find(candidate => candidate.name === name)!;
        return numeric((newest(other,subject) ?? newest(other,''))?.value) === null;
      });
      return {
        ...row?.cause_evidence ? {cause_evidence:String(row.cause_evidence),cause_recorder:String(row.cause_recorder),cause_added:Number(row.cause_added)} : {},
        ...row?.causes ? {causes:JSON.parse(String(row.causes)) as Cause[]} : {},
        ...before ? {earlier:{causes:JSON.parse(String(before.causes)) as Cause[],value:Number(before.value),measured:Number(before.measured)}} : {},
        subject,state:!row ? 'unmeasured' : value === null ? 'failed' : !target ? 'no_target' : !reached ? 'missed' : unpaired ? 'undecided' : 'met',
        stale:!!row && now-Number(row.measured) > Number(metric.stale_days)*dayMs,
        value,numerator:numeric(row?.numerator),denominator:numeric(row?.denominator),measured:numeric(row?.measured),
        recorder:row ? String(row.recorder) : null,evidence:row ? String(row.evidence) : null,reason:row?.reason == null ? null : String(row.reason),
        revision:String(row?.revision ?? ''),tools:String(row?.tools ?? ''),options:String(row?.options ?? ''),value_id:numeric(row?.id),
        target,distance:value === null || !target ? null : reached ? 0 : Math.abs(target.value-value),
        trend:own.filter(point => point.subject === subject).map(point => ({value:numeric(point.value),measured:Number(point.measured),condition:condition(point)})),
      };
    });
    const mine = links.filter(link => link.metric === metric.id);
    const departments = mine.filter(link => link.closed === null).map(link => ({role:String(link.role),kind:String(link.kind),pair:link.pair == null ? null : String(link.pair)}));
    const last = departments.length ? undefined : mine.sort((a,b) => Number(a.closed)-Number(b.closed)).at(-1);
    const branch:Branch=metric.tree ? JSON.parse(String(metric.tree)) : {};
    return {...branch,name:String(metric.name),confirms:String(metric.confirms),unit:String(metric.unit),direction:directionOf(metric),
      stale_days:Number(metric.stale_days),version:Number(metric.version),method:String(metric.method),departments,
      former:last ? {role:String(last.role),successor:last.successor == null ? null : String(last.successor)} : null,subjects};
  });
}

/** How many standings are met, missed and not decidable. Values of different metrics are never averaged. */
export function countStandings(metrics: readonly Followed[]) {
  const counts = {met:0,missed:0,undecided:0};
  for (const {state} of metrics.flatMap(metric => metric.direction === 'neutral' ? [] : metric.subjects)) counts[state === 'met' || state === 'missed' ? state : 'undecided']++;
  return counts;
}

function directionOf(metric: Row): Followed['direction'] {
  return metric.observational === 1 ? 'neutral' : metric.direction === 'up' ? 'up' : 'down';
}

async function metricNamed(db: DB, project: string, name: string | undefined): Promise<Row> {
  if (!name) return refuse('Name the metric.');
  const [found] = await db.batch([{
    sql:`SELECT m.*,v.version,v.method FROM metrics m JOIN metric_methods v ON v.metric=m.id
      WHERE m.project=? AND m.name=? ORDER BY v.version DESC LIMIT 1`,params:[project,name],
  }]);
  return found.rows[0] ?? refuse('No metric has that name. Read action=metrics, or add it with action=define.','metric_not_found',404);
}

async function departmentNamed(db: DB, project: string, role: string | undefined): Promise<number> {
  if (!role) return refuse('Name the department in role.');
  const [found] = await db.batch([{sql:'SELECT id FROM departments WHERE project=? AND name=? AND closed IS NULL',params:[project,role]}]);
  return Number((found.rows[0] ?? refuse('No department has that name now.','department_not_found',404)).id);
}
export { departmentNamed };

async function define(db: DB, project: string, agent: string, args: MetricArgs, now: number) {
  const {metric:name,confirms,method,unit,direction,stale_days} = args;
  if (!name) return refuse('Name the metric.');
  const [found] = await db.batch([{sql:'SELECT * FROM metrics WHERE project=? AND name=?',params:[project,name]}]);
  const known = found.rows[0];
  if (!known && (!confirms || !method || !unit || !direction)) return refuse('A new metric needs confirms, method, unit and direction.');
  if (known && ((unit && unit !== known.unit) || (direction && direction !== directionOf(known)))) {
    return refuse('A metric keeps its unit and direction, because its stored values would change their meaning. Define a new metric.','metric_conflict',409);
  }
  const neutral = direction === 'neutral';
  if (neutral && !known) {
    const [columns] = await db.batch([{sql:"SELECT name FROM pragma_table_info('metrics') WHERE name='observational'",params:[]}]);
    if (!columns.rows.length) return refuse('Apply migrations/neutral-metrics.sql before defining observational metrics.','metrics_unavailable',409);
  }
  const key = [project,name];
  await db.batch([{
    sql:`INSERT INTO metrics(project,name,confirms,unit,direction,stale_days,created${neutral ? ',observational' : ''}) SELECT ?,?,?,?,?,?,?${neutral ? ',1' : ''} WHERE ? IS NOT NULL ON CONFLICT DO NOTHING`,
    params:[...key,confirms ?? '',unit ?? '',neutral ? 'down' : direction ?? 'up',stale_days ?? 7,now,known ? null : 1],
  },{
    sql:'UPDATE metrics SET confirms=coalesce(?,confirms),stale_days=coalesce(?,stale_days) WHERE project=? AND name=?',
    params:[confirms ?? null,stale_days ?? null,...key],
  },{
    // A changed method is a new version. Its values never join the line of the former one.
    sql:`INSERT INTO metric_methods(metric,version,method,recorder,created)
      SELECT m.id,coalesce(max(v.version),0)+1,?,?,? FROM metrics m LEFT JOIN metric_methods v ON v.metric=m.id
      WHERE m.project=? AND m.name=? AND ? IS NOT NULL GROUP BY m.id
      HAVING max(v.version) IS NULL OR (SELECT method FROM metric_methods WHERE metric=m.id ORDER BY version DESC LIMIT 1)<>?`,
    params:[method ?? null,agent,now,...key,method ?? null,method ?? null],
  }]);
  const saved = await metricNamed(db,project,name);
  return {metric:name,version:saved.version,method:saved.method,stale_days:saved.stale_days};
}

async function link(db: DB, project: string, args: MetricArgs, open: boolean, now: number) {
  const {role,kind,pair,reason} = args;
  if (!reason) return refuse('Give a reason.');
  if (open && !kind) return refuse('Give kind: result, leading or guard.');
  const metric = await metricNamed(db,project,args.metric);
  const department = await departmentNamed(db,project,role);
  const other = pair === undefined ? null : Number((await metricNamed(db,project,pair)).id);
  if (other === metric.id) return refuse('A metric cannot be its own pair.');
  const [closed] = await db.batch([{
    sql:'UPDATE metric_links SET closed=?,closing=? WHERE metric=? AND department=? AND closed IS NULL RETURNING id',
    params:[now,reason,Number(metric.id),department],
  },...open ? [{
    sql:'INSERT INTO metric_links(metric,department,kind,pair,opened,reason) VALUES (?,?,?,?,?,?)',
    params:[Number(metric.id),department,kind!,other,now,reason],
  }] : []]);
  if (!open && !closed.rows.length) return refuse('This department does not follow that metric.','metric_conflict',409);
  return {metric:metric.name,role,followed:open,...open ? {kind,pair:pair ?? null} : {}};
}

/** Adds a target. An earlier one stays, and a target without a value ends the former one. */
export async function setTarget(db: DB, project: string, recorder: string, args: MetricArgs, now = Date.now()) {
  const {subject = '',value,due,starts_at,owner_words,approved_at} = args;
  if (!owner_words || !approved_at) return refuse('A target is the owner\'s. Give owner_words, as the owner wrote them, and approved_at.');
  if (approved_at > now+60_000) return refuse('approved_at lies in the future.');
  const metric = await metricNamed(db,project,args.metric);
  if (directionOf(metric) === 'neutral') return refuse('Observational metrics cannot have targets.');
  // An approval stored late must not stand above a newer one, so a target counts from its approval.
  const starts = starts_at ?? approved_at;
  if (due !== undefined && due < starts) return refuse('due lies before the target starts.');
  const [saved] = await db.batch([{
    sql:`INSERT INTO metric_targets(metric,subject,value,starts,due,words,approved,recorder,created)
      SELECT ?,?,?,?,?,?,?,?,? WHERE NOT EXISTS(SELECT 1 FROM metric_targets WHERE metric=? AND subject=? AND value IS ? AND due IS ? AND words=? AND approved=?)
      RETURNING id`,
    params:[Number(metric.id),subject,value ?? null,starts,due ?? null,owner_words,approved_at,recorder,now,Number(metric.id),subject,value ?? null,due ?? null,owner_words,approved_at],
  }]);
  return {metric:metric.name,subject,target:value ?? null,recorded:saved.rows.length>0};
}

async function record(db: DB, project: string, agent: string, args: MetricArgs, now: number) {
  const {subject = '',value,numerator,denominator,measured_at,revision = '',tools = '',options = '',evidence,reason} = args;
  if (!measured_at || !evidence) return refuse('A value needs measured_at, the time of the measurement, and evidence.');
  if (measured_at > now+60_000) return refuse('measured_at lies in the future.');
  if (value === undefined && !reason) return refuse('Give value, or reason when the measurement failed. 0 is a value.');
  if ((numerator === undefined) !== (denominator === undefined)) return refuse('numerator and denominator go together.');
  if (denominator !== undefined && denominator <= 0) return refuse('denominator: expected more than 0');
  const metric = await metricNamed(db,project,args.metric);
  const causes=breakdown(metric,args);
  const key = [Number(metric.id),Number(metric.version),subject,measured_at,revision,tools,options];
  const params=[...key,value ?? null,numerator ?? null,denominator ?? null,evidence,reason ?? null,agent,now];
  const [added,stored] = await db.batch([causes ? {
    sql:`INSERT INTO metric_values(metric,version,subject,measured,revision,tools,options,value,numerator,denominator,evidence,reason,recorder,created,causes)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT DO NOTHING RETURNING id`,
    params:[...params,causes],
  } : {
    sql:`INSERT INTO metric_values(metric,version,subject,measured,revision,tools,options,value,numerator,denominator,evidence,reason,recorder,created)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT DO NOTHING RETURNING id`,
    params,
  },{
    sql:`SELECT * FROM metric_values WHERE metric=? AND version=? AND subject=? AND measured=? AND revision=? AND tools=? AND options=? AND retracted IS NULL`,
    params:key,
  }]);
  const row = stored.rows[0]!;
  if (causes && row.causes!==causes) return refuse('Another breakdown is stored. Retract the measurement first.','metric_conflict',409,{id:row.id});
  if (row.value !== (value ?? null) || row.numerator !== (numerator ?? null) || row.denominator !== (denominator ?? null)) {
    return refuse('Another value is stored for this same measurement. Retract it by its id first, then record the right one.','metric_conflict',409,{id:row.id,value:row.value});
  }
  return {id:row.id,metric:metric.name,version:metric.version,subject,recorded:added.rows.length>0};
}

async function retract(db: DB, project: string, agent: string, args: MetricArgs, now: number) {
  if (!args.id || !args.reason) return refuse('Retracting needs the id of the value and a reason.');
  const [done] = await db.batch([{
    sql:`UPDATE metric_values SET retracted=?,retraction=?,retracted_by=? WHERE id=? AND retracted IS NULL
      AND metric IN (SELECT id FROM metrics WHERE project=?) RETURNING id`,params:[now,args.reason,agent,args.id,project],
  }]);
  if (!done.rows.length) return refuse('No stored value of this project has that id, or it is retracted already.','metric_conflict',409);
  return {id:args.id,retracted:true};
}

async function history(db: DB, project: string, args: MetricArgs) {
  const metric = await metricNamed(db,project,args.metric);
  // The cursor is the id of the last row read, and its time comes from that row.
  const [page] = await db.batch([{
    sql:`SELECT v.*
      FROM metric_values v WHERE v.metric=? AND (? IS NULL OR v.subject=?) AND v.measured>=? AND v.measured<=?
        AND (? IS NULL OR (v.measured,v.id)>(SELECT measured,id FROM metric_values WHERE id=?))
      ORDER BY v.measured,v.id LIMIT ?`,
    params:[Number(metric.id),args.subject ?? null,args.subject ?? null,args.from ?? 0,args.until ?? Number.MAX_SAFE_INTEGER,args.after ?? null,args.after ?? null,historyPage+1],
  }]);
  await explanations(db,page.rows);
  const values = page.rows.slice(0,historyPage).map(({cause_evidence,cause_recorder,cause_added,id,version,subject,value,numerator,denominator,measured,revision,tools,options,evidence,reason,recorder,retracted,retraction,causes})=>({
    id,version,subject,value,numerator,denominator,measured_at:measured,revision,tools,options,evidence,reason,recorder,retracted_at:retracted,retraction,
    ...cause_evidence ? {cause_evidence,cause_recorder,cause_added} : {},
    ...causes ? {causes:JSON.parse(String(causes))} : {},
  }));
  return {metric:metric.name,unit:metric.unit,values,...page.rows.length>historyPage ? {after:values.at(-1)!.id} : {}};
}

export async function metricAction(db: DB, project: string, who: Who, agent: string, action: string, args: MetricArgs, now = Date.now()): Promise<Record<string,unknown>> {
  if (action === 'metrics') {
    const all = await followedMetrics(db,project,now);
    if (!all) return {metrics:null};
    const metrics = args.role ? all.filter(metric => metric.departments.some(department => department.role === args.role)) : all;
    // The trend and an earlier breakdown are for the screen. An agent that wants them reads action=history.
    return {counts:countStandings(metrics),metrics:metrics.map(({subjects,...metric}) => ({...metric,subjects:subjects.map(({trend:_,earlier:__,...standing}) => standing)}))};
  }
  return withTables(async () => {
    if (action === 'history') return history(db,project,args);
    if (action === 'record') return record(db,project,agent,args,now);
    if (action === 'retract') return retract(db,project,agent,args,now);
    if (action === 'target') return setTarget(db,project,agent,args,now);
    await requireLeader(db,project,who,action === 'define' ? undefined : args.role);
    if (action==='explain') return explain(db,await metricNamed(db,project,args.metric),agent,args,now);
    if (action==='arrange') {
      const metric=await metricNamed(db,project,args.metric);
      treeReady(metric);
      const {path,hypotheses}=args;
      if (!path || !hypotheses || [...path,...hypotheses].some(s=>!s.trim() || s!==s.trim() || s===args.metric))
        return refuse('Give path and hypotheses without blank or self references. Use empty lists to clear.');
      const [saved]=await db.batch([{
        sql:`UPDATE metrics SET tree=? WHERE id=? AND project=? AND
          (SELECT count(*) FROM metrics WHERE project=? AND name IN (SELECT value FROM json_each(?)))=? RETURNING name`,
        params:[JSON.stringify({path,hypotheses}),Number(metric.id),project,project,JSON.stringify(hypotheses),hypotheses.length],
      }]);
      if (!saved.rows.length) return refuse('Every hypothesis must name a metric in this project.');
      return {metric:args.metric,path,hypotheses};
    }
    return action === 'define' ? define(db,project,agent,args,now) : link(db,project,args,action === 'follow',now);
  });
}
