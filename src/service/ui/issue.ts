/** The issue page beside the board: what the issue is for, where it stands, and its history. It reorders the text an agent wrote and drops none of it. */
import { blockerIsActive, type Comment } from '../../records/index.ts';
import type { IssueView } from './pages.ts';
import { bodyAfterTitle, canWrite, compactTime, escape, fullTime, icon, issueHref, labelChip, lang, liveForm, mono, person, projectHref, secondsOf, shortProject, timeTag,
  title, type Viewer } from './html.ts';
import { holderName } from './rows.ts';

type Section = { name: string; text: string };
const plain = (heading: string) => heading.replace(/[（(].*$/,'').replace(/[:：]\s*$/,'').trim();
// The headings agents write for the same four questions, the best match first.
const panels: readonly (readonly [string,readonly RegExp[]])[] = [
  ['概要',[/^(概要|目的|ゴール|summary|goal)$/i,/^(やること|すること|何を)/]],
  ['背景',[/^(背景|なぜ.*|理由|why|background|context)$/i,/^オーナーの言葉/]],
  ['現状',[/^(現状|(今|いま)の(状態|様子)|状態|status|current state)$/i,/^(分かったこと|起きたこと)$/]],
  ['次のステップ',[/^(次の(1手|一手|ステップ|作業)|次にすること|次|next( steps?)?)$/i,/^進め方$/]],
];
const condition = /^(終わりの条件|完了(の)?条件|done when|acceptance criteria)$/i;

/** The line that closes a code block opened at `at`, or -1. Marks that close on their own line, or never, open nothing. */
function blockEnd(lines: readonly string[], at: number): number {
  return /^\s*```[^`]*$/.test(lines[at]!) ? lines.findIndex((line,index) => index>at && /^\s*```\s*$/.test(line)) : -1;
}

/** Splits a body at its second-level headings, and at a known heading written as a bare line. Headings inside a code block stay text. */
export function sections(body: string): { lead: string; parts: Section[] } {
  const parts: Section[] = [], lead: string[] = [], lines = body.split('\n');
  let closes = -1;
  lines.forEach((line,at) => {
    if (at>closes) closes = Math.max(closes,blockEnd(lines,at));
    const bare = plain(line);
    const name = at<=closes ? undefined : /^##\s+(.+)$/.exec(line)?.[1]?.trim()
      ?? (bare !== '' && (condition.test(bare) || panels.some(([,names]) => names[0]!.test(bare))) ? line.trim() : undefined);
    if (name !== undefined) parts.push({name,text:''});
    else if (parts.length) parts.at(-1)!.text += line+'\n';
    else lead.push(line);
  });
  return {lead:lead.join('\n').trim(),parts:parts.map(({name,text}) => ({name,text:text.trim()}))};
}

// Code, then bold, then links. A mark without its partner, or inside a word as in 2**10, is text.
const marks = /`([^`\n]+)`|(?<![\w*])\*\*(?=[^\s*])([^\n]*?[^\s*])\*\*(?![\w*])|(https:\/\/[^\s<>"'`、。」）)*]+)/g;
function inline(text: string): string {
  let out = '', from = 0;
  for (const found of text.matchAll(marks)) {
    const [whole,code,bold,url] = found;
    out += escape(text.slice(from,found.index))+(code !== undefined ? `<code>${escape(code)}</code>` : bold !== undefined ? `<b>${inline(bold)}</b>` : `<a href="${escape(url!)}">${escape(url!)}</a>`);
    from = found.index+whole.length;
  }
  return out+escape(text.slice(from));
}

/** Shows the few marks agents write: lists, quotes, small headings and code blocks. Everything else stays as it was written. */
export function written(text: string): string {
  let out = '', list = '';
  const end = () => { if (list) { out += `</${list}>`; list = ''; } };
  const lines = text.split('\n');
  for (let at = 0;at<lines.length;at++) {
    const line = lines[at]!, closes = blockEnd(lines,at);
    if (closes>at) {
      end();
      const label = line.replace(/^\s*```/,'').trim();
      out += `${label ? `<small>${escape(label)}</small>` : ''}<pre>${escape(lines.slice(at+1,closes).join('\n'))}</pre>`;
      at = closes;
      continue;
    }
    const item = /^\s*(?:([-*])|(\d+)\.)\s+(.*)$/.exec(line), heading = /^#{1,6}\s+(.*)$/.exec(line), quote = /^>(?:\s(.*))?$/;
    if (item) {
      const kind = item[1] ? 'ul' : 'ol';
      if (list !== kind) { end(); list = kind; out += `<${kind}>`; }
      out += `<li${item[2] ? ` value="${Number(item[2])}"` : ''}>${inline(item[3]!)}</li>`;
      continue;
    }
    end();
    if (quote.test(line)) {
      const said = [quote.exec(line)![1] ?? ''];
      while (at+1<lines.length && quote.test(lines[at+1]!)) said.push(quote.exec(lines[++at]!)![1] ?? '');
      out += `<blockquote>${said.map(inline).join('<br>')}</blockquote>`;
    } else if (heading) out += `<h4>${inline(heading[1]!)}</h4>`;
    else if (line.trim()) out += `<p>${inline(line)}</p>`;
  }
  end();
  return out;
}

/** The first sentences that fit into a panel, and whether the whole text says more. Only a bullet, a heading mark or a quote mark before a space goes; numbers stay. */
export function gist(text: string, limit = 120): { text: string; cut: boolean } {
  const whole = text.split('\n').map(line => line.trim()).filter(Boolean).join('\n');
  // A full commit hash says nothing to a reader; the first letters name it, and the whole text keeps it.
  const brief = whole.split('\n').map(line => line.replace(/^(?:[-*]|>|#{1,6})\s+/,'')).join('\n').replace(/\b([0-9a-f]{8})[0-9a-f]{20,}\b/g,'$1');
  const more = whole.includes('```') || /[0-9a-f]{28}/.test(whole);
  if (brief.length<=limit) return {text:brief,cut:more};
  let kept = '';
  for (const sentence of brief.match(/[^。\n]+[。\n]?/g) ?? []) { if (kept && (kept+sentence).length>limit) break; kept += sentence; }
  return {text:kept.length>limit*1.5 ? `${[...kept].slice(0,limit).join('')}…` : kept.trim(),cut:true};
}

// The writer's own heading stands under the label whenever its words differ. A tip alone would hide it on a phone.
const heading = (name: string, from?: Section, count = '') => `<h2>${name}${from && from.name !== name ? `<small class="own">${escape(from.name)}</small>` : ''}${count ? `<small>${count}</small>` : ''}</h2>`;
const fold = (name: string, inner: string, count = '', open = false, id = '') => `<details class="fold"${id ? ` id="${id}"` : ''}${open ? ' open' : ''}><summary>${icon('chev',true)}<span>${escape(name)}</span><small>${count}</small></summary><div>${inner}</div></details>`;

function historyEntry(comment: Comment, viewer: Viewer, edit: string): string {
  const at = secondsOf(comment.created_at), short = gist(comment.body,160);
  const text = short.cut ? `<details class="long"><summary><span${lang(short.text)}>${inline(short.text)}</span><small>全文を見る</small></summary><div class="written"${lang(comment.body)}>${written(comment.body)}</div></details>`
    : `<div class="written"${lang(comment.body)}>${written(comment.body)}</div>`;
  const stars = comment.stars ? ` <small>★${comment.stars}</small>` : '', edited = typeof comment.updated_at === 'string' ? ` <small>編集済み ${timeTag(secondsOf(comment.updated_at),compactTime(secondsOf(comment.updated_at),viewer.zone,viewer.now))}</small>` : '';
  return `<li id="comment-${escape(comment.id)}"><span class="at">${timeTag(at,compactTime(at,viewer.zone,viewer.now))}</span><div><b title="${escape(person(viewer,comment.created_by))}">${escape(comment.handle ?? person(viewer,comment.created_by))}</b>${stars}${edited}${text}${edit}</div></li>`;
}

/** `forms` holds the parts that change something, by name; `edits` the form of each comment the viewer may edit. */
export function issueDetail(view: IssueView, viewer: Viewer, page: { forms: ReadonlyMap<string,string>; edits: ReadonlyMap<string,string>; department: string | null; waits: boolean }): string {
  const {issue} = view, {forms} = page, form = (name: string) => forms.get(name) ?? '';
  const {lead,parts} = sections(bodyAfterTitle(issue.body));
  const used = new Set<Section>();
  const take = (names: readonly RegExp[]) => {
    for (const name of names) { const found = parts.find(part => !used.has(part) && part.text && name.test(plain(part.name))); if (found) { used.add(found); return found; } }
    return undefined;
  };
  const conditions = take([condition]);
  const rest: string[] = [];
  let early = '';
  const shown = panels.flatMap(([name,names]) => {
    const found = take(names), text = found?.text ?? (name === '概要' ? lead : '');
    if (!text) return [];
    const short = gist(text);
    if (short.cut) rest.push(fold(found ? found.name : '概要の全文',`<div class="written"${lang(text)}>${written(text)}</div>`));
    return [`<div${name === '次のステップ' ? ' class="next"' : ''}>${heading(name,found)}<p${lang(short.text)}>${inline(short.text)}</p></div>`];
  });
  // A lead that a summary of its own pushed out is still text of the issue.
  if (lead && parts.some(part => used.has(part) && panels[0]![1].some(name => name.test(plain(part.name))))) early = `<div class="written"${lang(lead)}>${written(lead)}</div>`;
  for (const part of parts) if (!used.has(part)) rest.push(fold(part.name,`<div class="written"${lang(part.text)}>${written(part.text) || '<p>なし</p>'}</div>`));

  const checks = view.items.filter(item => item.kind === 'check' && item.state !== 'withdrawn'), met = checks.filter(item => item.state !== 'open').length;
  const lines = (conditions?.text ?? '').split('\n').filter(line => line.trim());
  const boxes = lines.map(line => /^\s*(?:[-*]|\d+\.)\s+\[([ xX])\]\s+(.*)$/.exec(line));
  const ticked = boxes.length>0 && boxes.every(Boolean);
  const rows = checks.length ? checks.map(item => ({done:item.state !== 'open',text:item.text})) : ticked ? boxes.map(box => ({done:box![1] !== ' ',text:box![2]!})) : [];
  const goal = rows.length ? `<section class="goal">${heading('完了条件',checks.length ? undefined : conditions,`${checks.length ? met : rows.filter(row => row.done).length} / ${rows.length}`)}<ul class="checks">${rows.map(row =>
    `<li${row.done ? ' class="done"' : ''}><i role="img" aria-label="${row.done ? '完了' : '未完了'}">${row.done ? icon('check',true) : ''}</i><span${lang(row.text)}>${inline(row.text)}</span></li>`).join('')}</ul></section>`
    : conditions ? `<section class="goal">${heading('完了条件',conditions)}<div class="written"${lang(conditions.text)}>${written(conditions.text)}</div></section>` : '';
  if (checks.length && conditions) rest.unshift(fold(conditions.name,`<div class="written"${lang(conditions.text)}>${written(conditions.text)}</div>`));

  const waiting = view.blockers.filter(blocker => blockerIsActive(blocker.status)).length, held = view.claim.state === 'active';
  const [state,tone] = issue.status === 'closed' ? ['完了','land'] : page.waits ? ['要対応','you'] : waiting ? ['ブロック中','stuck'] : issue.status === 'deferred' ? ['保留中','rest']
    : held || issue.status === 'in_progress' ? ['作業中','agents'] : ['未着手','rest'];
  const repositories = issue.labels.flatMap(label => label.startsWith('repo:') ? [label.slice(5)] : []);
  const facts = ([['部署',page.department],['リポジトリ',repositories.map(shortProject).join('、') || null],['担当者',view.claim.state === 'active' ? holderName(viewer,view.claim) : null],['優先度',`P${issue.priority}`]] as const)
    .flatMap(([name,value]) => value ? [`<span>${name} <b>${escape(value)}</b></span>`] : []).join('');
  const created = secondsOf(issue.created_at), updated = secondsOf(issue.updated_at), labels = issue.labels.filter(label => !label.startsWith('repo:'));
  const record = `<dl class="kv"><dt>作成</dt><dd>${timeTag(created,fullTime(created,viewer.zone))}　${escape(person(viewer,issue.created_by))}</dd><dt>更新</dt><dd>${timeTag(updated,fullTime(updated,viewer.zone))}　${escape(person(viewer,issue.updated_by))}</dd>`
    + (issue.closed_at == null ? '' : `<dt>完了</dt><dd>${timeTag(secondsOf(issue.closed_at),fullTime(secondsOf(issue.closed_at),viewer.zone))}${issue.closed_by == null ? '' : `　${escape(person(viewer,issue.closed_by))}`}</dd>`)
    + `<dt>種類</dt><dd>${escape(issue.type)}</dd>${labels.length ? `<dt>ラベル</dt><dd class="chips">${labels.map(labelChip).join('')}</dd>` : ''}</dl>`;
  const family = form('family')+form('found');
  const more = [...rest,
    form('images') && fold('画像',form('images')),
    fold('先に終わらせる Issue',form('blockers'),waiting ? `${waiting}件` : '',waiting>0),
    family && fold('関連する Issue',family),
    fold('担当するエージェント',form('dispatch')),
    form('land') && fold('main に入れる順番',form('land')),
    canWrite(viewer) ? fold('状態、優先度、ラベルを変える',form('change')) : '',
    form('edit') && fold('本文を編集する',form('edit')),
    fold('記録',record)].join('');

  const comments = [...view.comments].reverse(), entry = (comment: Comment) => historyEntry(comment,viewer,page.edits.get(comment.id) ?? '');
  const older = comments.slice(12);
  const write = canWrite(viewer) ? liveForm(`/ui/i/${issue.id}/comment`,{return:`/ui/i/${issue.id}`},
    '<div class="field"><label for="new-comment">コメント</label><textarea id="new-comment" name="body" rows="3" required></textarea></div><button class="btn">送信</button>') : '';
  const text = title(issue.body);
  return `<div class="issue" lang="ja"><a class="back" href="${escape(projectHref(null,issue.project))}">${icon('back',true)}Issues</a>
    <div class="sides"><article><div class="ident"><span class="state ${tone}">${state}</span>${mono(issue.id)}${view.parent ? `<a href="${escape(issueHref(view.parent.id))}">親 ${escape(view.parent.id)}</a>` : ''}</div>
    <h1${lang(text)}>${escape(text)}</h1><p class="facts">${facts}</p>${canWrite(viewer) ? '<p class="jump"><a class="btn" href="#history">コメントする</a></p>' : ''}
    ${form('decide')}${form('done')}${form('items')}${parts.length || lead ? '' : '<p class="hint">本文はまだありません。</p>'}${shown.length ? `<div class="panels">${shown.join('')}</div>` : ''}${early}${goal}<div class="folds">${more}</div></article>
    <section id="history" aria-label="履歴"><h2>履歴</h2><div id="comment">${write}</div>${comments.length ? `<ol>${comments.slice(0,12).map(entry).join('')}</ol>` : '<p class="hint">まだありません。</p>'}
    ${older.length ? `<details class="older"><summary>以前の履歴 ${older.length}件</summary><ol>${older.map(entry).join('')}</ol></details>` : ''}</section></div></div>`;
}

export const issueStyles = `
.issue{display:flex;flex-direction:column;gap:8px;margin-bottom:24px;color:var(--ink)}.issue .back{display:inline-flex;align-items:center;align-self:flex-start;gap:6px;min-height:44px;font-size:14px;font-weight:700;color:var(--ink2);text-decoration:none}
.issue .sides{display:grid;grid-template-columns:minmax(0,1fr) minmax(300px,380px);gap:16px;align-items:start}
.issue article,#history{min-width:0;margin:0;padding:24px;border:1px solid var(--hair);border-radius:14px;background:var(--surface)}.issue article{display:flex;flex-direction:column;gap:18px}#history{padding:20px;scroll-margin-top:calc(var(--frame-h,0px) + 12px)}
.issue .ident{display:flex;flex-wrap:wrap;align-items:center;gap:10px;font-size:13px;color:var(--ink2)}.issue .state{min-width:64px;padding:3px 12px;border-radius:999px;text-align:center;font-size:12px;font-weight:700;color:var(--ink2);background:var(--bg)}
.issue .state.agents{color:var(--agents);background:var(--agents-wash)}.issue .state.you{color:var(--you);background:var(--you-wash)}.issue .state.stuck{color:var(--stuck);background:var(--stuck-wash)}.issue .state.land{color:var(--land);background:var(--land-wash)}
.issue h1{margin:0;font-size:26px;line-height:1.4;overflow-wrap:anywhere}.issue .facts{display:flex;flex-wrap:wrap;gap:4px 18px;margin:0;font-size:13px;color:var(--ink2)}.issue .facts b{color:var(--ink)}.issue .jump{display:none;margin:0}
.issue article>.card{margin:0}.panels{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,240px),1fr));gap:12px}.panels>div{min-width:0;padding:16px;border-radius:12px;background:var(--bg)}
.panels h2{margin:0 0 6px;font-size:13px;color:var(--ink2)}.panels p{margin:0;font-size:16px;line-height:1.6;white-space:pre-line;overflow-wrap:anywhere}.panels .next{background:var(--ink);color:var(--surface)}.panels .next h2{color:inherit;opacity:.8}
.goal h2,#history h2{display:flex;justify-content:space-between;margin:0 0 10px;font-size:15px}.panels h2 small{display:block;font-weight:400;font-size:12px;overflow-wrap:anywhere}.goal h2{gap:10px}.goal h2 .own{flex:1 1 0;min-width:0;font-weight:400;overflow-wrap:anywhere}.goal h2 small{font-size:13px;color:var(--ink2)}
.checks{display:flex;flex-direction:column;gap:10px;list-style:none;margin:0;padding:0}.checks li{display:grid;grid-template-columns:20px minmax(0,1fr);gap:10px;font-size:14px;line-height:20px;font-weight:700;overflow-wrap:anywhere}.checks li.done{font-weight:400;color:var(--ink2)}
.checks i{display:grid;place-items:center;box-sizing:border-box;width:20px;height:20px;border:1.5px solid var(--edge);border-radius:5px}.checks .done i{border-color:var(--land);background:var(--land-wash);color:var(--land)}.checks svg{width:12px;height:12px}
.fold{border-top:1px solid var(--hair)}.fold>summary{display:grid;grid-template-columns:16px minmax(0,1fr) auto;align-items:center;gap:8px;min-height:44px;cursor:pointer;list-style:none;font-size:14px;font-weight:700}.fold>summary::-webkit-details-marker{display:none}
.fold>summary svg{transition:transform .12s}.fold[open]>summary svg{transform:rotate(90deg)}.fold>summary small{font-weight:400;color:var(--ink2)}.fold>div{padding:2px 0 18px 24px}.fold .card{padding:0;border:0;background:none;box-shadow:none}.fold .card>h2{display:none}
.written{font-size:15px;line-height:1.7;overflow-wrap:anywhere}.written>:first-child{margin-top:0}.written>:last-child{margin-bottom:0}.written p{margin:0 0 8px}.written h4{margin:14px 0 6px;font-size:14px}.written ul,.written ol{margin:0 0 10px;padding-left:22px}.written li{margin-bottom:4px}.written ul{list-style:disc}.written ol{list-style:decimal}#history .written ul,#history .written ol{display:block;margin:0 0 8px}#history .written li{display:list-item}
.written pre{overflow:auto;padding:12px;border-radius:8px;background:var(--bg);font-size:13px;line-height:1.5}.written code{padding:1px 5px;border-radius:5px;background:var(--bg);font-size:.88em}.written blockquote{margin:0 0 10px;padding:10px 14px;border-radius:10px;background:var(--bg);color:var(--ink)}
#history ol{display:flex;flex-direction:column;gap:16px;list-style:none;margin:18px 0 0;padding:0}#history li{display:grid;grid-template-columns:64px minmax(0,1fr);gap:10px;font-size:14px;scroll-margin-top:calc(var(--frame-h,0px) + 12px)}#history .at{font-size:12px;line-height:20px;color:var(--ink2)}
#history li b{font-size:13px;line-height:20px;overflow-wrap:anywhere}#history li small{color:var(--ink2);font-size:12px}#history .written{font-size:14px;line-height:1.6}#history .long>summary{list-style:none;cursor:pointer;line-height:1.6;white-space:pre-line;overflow-wrap:anywhere}#history .long>summary::-webkit-details-marker{display:none}
#history .long>summary small{display:block;margin-top:2px;text-decoration:underline}#history .long[open]>summary span{display:none}#history .long[open]>summary small{font-size:0}#history .long[open]>summary small::after{content:"閉じる";font-size:12px}#history .older{margin-top:16px}#history .older>summary{min-height:32px;font-size:13px;font-weight:700;cursor:pointer}
@media(max-width:1100px){.issue .sides{grid-template-columns:minmax(0,1fr)}.issue article,#history{padding:16px}.issue h1{font-size:20px}.issue .jump{display:block}.fold>div{padding-left:0}}
`;
