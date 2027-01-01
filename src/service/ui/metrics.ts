/**
 * The numbers a project follows, shown on top of Outcomes. They live in one shared memory with a fixed title, so the
 * agent that measured a value writes it with the memory tools, and no page holds a metric of its own.
 */
import type { SqlExecutor } from '../../records/persistence/persistence.ts';
import { escape } from './html.ts';

export const metricsTitle = 'Project metrics';

type Value = { subject: string; value: string; date: string; by: string };
export type Metric = { name: string; goal: string; values: Value[] };

// The date is the day of the measurement. A day that does not exist is a typing error, never a date to show.
const isDay = (text: string) => /^\d{4}-\d{2}-\d{2}$/.test(text) && new Date(text+'T00:00:00Z').toJSON()?.slice(0,10) === text;

/**
 * Reads `## name`, one `目標: …` line, and `- subject | value | YYYY-MM-DD | who` lines. A number without its day and
 * its author proves nothing, so such a line is not shown as a value. It is returned in `unread`, and the page names it.
 */
export function readMetrics(body: string): { metrics: Metric[]; unread: string[] } {
  const metrics: Metric[] = [], unread: string[] = [];
  for (const raw of body.split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    const metric = metrics.at(-1);
    const heading = /^##\s+(.+)$/u.exec(line);
    if (heading) { metrics.push({name:heading[1]!,goal:'',values:[]}); continue; }
    const goal = /^(?:目標|Goal)\s*[：:]\s*(.*)$/u.exec(line);
    if (metric && goal && !metric.goal) { metric.goal = goal[1]!; continue; }
    const [subject = '',value = '',date = '',by = '',...rest] = (/^-\s+(.+)$/u.exec(line)?.[1] ?? '').split('|').map(part=>part.trim());
    const known = !!value && isDay(date) && !!by;
    if (metric && subject && !rest.length && (known || (!value && !date && !by))) metric.values.push({subject,value,date,by});
    else unread.push(line);
  }
  return {metrics,unread};
}

/** The stored note, newest first when the title was used twice. */
export async function metricsNote(db: SqlExecutor, project: string) {
  const [notes] = await db.batch([{
    sql:'SELECT id,body FROM memories WHERE project=? AND title=? ORDER BY updated_at DESC,id LIMIT 2',params:[project,metricsTitle],
  }]);
  const note = notes.rows[0];
  return note ? {id:String(note.id),several:notes.rows.length>1,...readMetrics(String(note.body))} : null;
}

export function metricsBlock(note: Awaited<ReturnType<typeof metricsNote>>): string {
  if (!note || (!note.metrics.length && !note.unread.length)) return '';
  const rows = note.metrics.map(({name,goal,values})=>`<li><b>${escape(name)}</b><span class="aim">${goal ? '目標 '+escape(goal) : '目標未設定'}</span>
    <ul>${(values.length ? values : [{subject:'',value:'',date:'',by:''}]).map(({subject,value,date,by})=>
      `<li><span>${escape(subject)}</span><strong${value?'':' class="none"'}>${value ? escape(value) : '未計測'}</strong><small>${value ? escape(date)+' · '+escape(by) : ''}</small></li>`).join('')}</ul></li>`).join('');
  return `<h2>Metrics</h2>${rows ? `<ul class="metrics" aria-label="Goal, current value and day of measurement">${rows}</ul>` : ''}
    ${note.unread.length ? `<p role="note">共有メモ ${escape(note.id)} に、読み込めない行が${note.unread.length}行あります。書式は「- 対象 | 値 | 2027-01-31 | 記録者」です。<br>${note.unread.slice(0,3).map(escape).join('<br>')}</p>` : ''}
    ${note.several ? '<p role="note">同じ題名の共有メモが複数あります。最後に更新されたものを表示しています。</p>' : ''}`;
}

export const metricsStyles = `
.purpose{font-size:18px;font-weight:600}
.outcomes .metrics{margin:10px 0 26px;border:1px solid var(--hair);border-radius:12px;background:var(--surface)}
.metrics>li{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,11em) minmax(0,1.5fr);gap:4px 16px;padding:12px 16px}
.metrics>li+li{border-top:1px solid var(--hair)}
.metrics .aim{color:var(--ink2);font-size:14px}
.metrics ul li{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:0 12px;font-size:14px}.metrics ul li+li{margin-top:6px}
.metrics strong{text-align:right;font-size:16px}.metrics strong.none{color:var(--ink2);font-weight:400;font-size:14px}
.metrics small{grid-column:1/-1}
@media(max-width:720px){.metrics>li{grid-template-columns:minmax(0,1fr)}.metrics ul{margin-top:6px}}
`;
