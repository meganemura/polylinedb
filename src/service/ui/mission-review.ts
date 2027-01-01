/** What a department's page says about its mission review: its own answer, the answers below it, and the former texts. */
import type { ReviewRow as Row, ReviewEntry as Entry } from '../../records/index.ts';
import { roundBelow } from '../../records/index.ts';
import { escape } from './html.ts';
import { missionBlock } from './mission.ts';

const outcomes = {changed:'変更あり',kept:'変更なし',asked:'変更せず、配下の部署へ見直しを依頼'};

function answerer(row: Row): string {
  return row.waiting_for.length ? row.waiting_for.map(escape).join('、')
    : row.leader ? escape(row.leader)+(row.paused ? '（休止中）' : '') : '上位の部署のリーダー';
}

function waiting(row: Row, time: (value: unknown) => string): string {
  return row.proposal!==null ? `変更案が出ました。${answerer(row)} の判断待ち` : `${answerer(row)} の回答待ち · 依頼 ${time(row.asked)}`;
}

const answered = (last: {outcome: Entry['outcome']; reason?: string | null; at: number; by: string | null; approval?: Entry['approval']}, time: (value: unknown) => string) =>
  `<b>${outcomes[last.outcome]}</b> · ${last.by===null ? 'オーナー' : escape(last.by)}${last.approval ? ' が登録' : ''} · ${time(last.at)}${last.approval ?
    `<br>オーナーの承認「${escape(last.approval.words)}」 · ${time(last.approval.at)}` : ''}${last.reason ? '<br>理由 · '+escape(last.reason) : ''}`;

export function missionReview(rows: readonly Row[], role: unknown, history: readonly Entry[],
  time: (value: unknown) => string, href: (role: string) => string,
  restore: (former: string) => string): string {
  const row = rows.find(r=>r.role===role);
  const round = roundBelow(rows,String(role));
  if (!row || (row.review===null && !row.last && !round.length)) return '';
  const done = round.filter(r=>r.state==='answered').length;
  const former = history.filter(entry=>entry.outcome==='changed');
  return `<div class="review"><h2>Mission review</h2>
    ${row.review!==null ? `<p class="open">${waiting(row,time)}</p>` : ''}
    ${row.last ? `<p>前回の見直し · ${answered(row.last,time)}</p>` : ''}
    ${round.length ? `<p>配下の部署の回答 ${done} / ${round.length}${done===round.length ? ' · <b>すべて回答済み</b>' : ''}</p>
      <ul>${round.map(({row:below,state})=>`<li><a href="${href(below.role)}">${escape(below.role)}</a>　${
        state==='later' ? '上位の部署の回答のあとに届きます' : state==='answered' ? answered(below.last!,time) : waiting(below,time)}</li>`).join('')}</ul>` : ''}
    ${former.length ? `<details><summary>Compare with the earlier mission</summary>${former.map(entry=>
      `<div class="change"><p>${answered(entry,time)}</p><h3>Before</h3>${entry.before ? missionBlock(entry.before) : '<p>未設定</p>'}
      <h3>After</h3>${missionBlock(entry.after)}${entry.before && entry.before!==row.mission ? restore(entry.before) : ''}</div>`).join('')}</details>` : ''}</div>`;
}

export const reviewStyles = `
.review{margin:16px 0;padding:12px 0;border-block:1px solid var(--hair);font-size:14px}.review h2{font-size:15px;margin:0 0 6px}
.review p{margin:5px 0;line-height:1.65}.review .open{color:var(--stuck);font-weight:600}
.review ul{list-style:none;margin:0;padding:0}.review li{padding:8px 0;border-top:1px solid var(--hair);line-height:1.6}.review li a{font-weight:600}
.review .mission ul{list-style:disc;padding-left:20px}.review .mission li{padding:0;border:0}
.review summary{padding:8px 0}.review h3{font-size:13px;color:var(--ink2);margin:12px 0 4px}.review .change+.change{margin-top:14px;padding-top:10px;border-top:1px solid var(--hair)}
`;
