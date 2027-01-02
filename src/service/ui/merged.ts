/**
 * How many pull requests reached main, as the server counted them. A count is an amount of work and no result, so
 * nothing here ranks: departments keep the order of the page, and agents the order of their names.
 */
import type { mergedPullCounts } from '../../records/index.ts';
import { escape, fullTime } from './html.ts';

type Counts = Awaited<ReturnType<typeof mergedPullCounts>>;

/** order is the departments as the page lists them. One the page no longer has keeps its count, at the end. */
export function mergedBlock(counts: Counts, view: { week: boolean; order: readonly string[]; zone?: string; href: (role: string) => string }): string {
  if (counts===undefined) return '';
  const head = `<section class="merged"><h2>Pull requests merged</h2>`;
  // No count is not a count of 0.
  if (!counts) return head+'<p>今日の分はまだ集めていません。</p></section>';
  const {total,unknown,roles,agents} = view.week ? counts.week : counts.today;
  // Shares of a few known pulls would read as the work of the departments while most of it has no name.
  const known = unknown*2<=total;
  const place = (name: string) => view.order.includes(name) ? view.order.indexOf(name) : view.order.length;
  const departments = [...roles].sort((a,b) => place(a.name)-place(b.name)).map(({name,count}) =>
    `<li>${view.order.includes(name) ? `<a href="${view.href(name)}">${escape(name)}</a>` : escape(name)} <b>${count}本</b></li>`).join('');
  return `${head}<p class="merged-total"><b>${total}本</b> <small>${view.week ? '今日までの7日間' : '今日'}（日本時間）${view.week ? ` · 今日 <b>${counts.today.total}本</b>` : ''} · ${escape(fullTime(counts.checkedAt/1000,view.zone))} に GitHub で確認</small></p>
    ${counts.missing.length ? `<p class="merged-unknown">今日まだ数えられていないリポジトリがあります（${counts.missing.map(escape).join('、')}）。本数には入っていません。</p>` : ''}
    ${!known ? '<p class="merged-unknown">部署ごとの数は、担当が分かるプルリクエストが半分以上になったら表示します。</p>' : departments || unknown ? `<ul>${departments}${unknown ? `<li class="merged-unknown">担当不明 <b>${unknown}本</b></li>` : ''}</ul>` : ''}
    ${known && agents.length ? `<details><summary>エージェントごと</summary><ul>${agents.map(({name,count}) => `<li>${escape(name)} <b>${count}本</b></li>`).join('')}</ul></details>` : ''}</section>`;
}

export const mergedStyles = `
.merged{display:block;margin:18px 0}.merged-total{margin:4px 0}.merged-total>b{font-size:24px}
.merged ul{display:flex;flex-wrap:wrap;gap:4px 18px;list-style:none;margin:6px 0;padding:0}.merged-unknown{color:var(--ink2)}
.merged summary{cursor:pointer}
`;
