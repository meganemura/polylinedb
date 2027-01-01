import { escape } from './html.ts';

export const glossaryStyles = `
#glossary{display:block;scroll-margin-top:calc(var(--head-h) + 24px);margin:24px 0}
#glossary h2{margin:0;color:var(--ink)}
#glossary form{flex:1 1 320px;max-width:560px;gap:8px}
#glossary input[type=search]{min-width:0;flex:1 1 140px}
#glossary details{background:var(--surface);border:1px solid var(--hair);border-radius:12px}
#glossary summary{padding:12px 16px}
#glossary summary:focus-visible{border-radius:12px}
#glossary .badge{margin-left:8px}
#glossary .proposed{color:var(--stuck);background:var(--stuck-wash)}
#glossary .definition{padding:12px 16px;border-top:1px solid var(--hair)}
#glossary .definition p{white-space:pre-wrap;color:var(--ink);margin:0 0 10px}
#glossary .excerpt{display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;margin-top:4px}
#glossary details[open] .excerpt{display:none}
#glossary nav{display:flex;flex-wrap:wrap;gap:4px 12px}
`;

const normalize = (value: string) => value.normalize('NFKC').toLowerCase();

export function glossary(rows: readonly Record<string,unknown>[], current: string, query: string): string {
  const terms = rows.flatMap(row => {
    const match = /^(Core term|Term|Proposed term): (.+)$/u.exec(String(row.title ?? ''));
    const name = match?.[2].trim();
    if (!match || !name) return [];
    const body = String(row.body ?? '');
    return [{ name, body, proposed: match[1] === 'Proposed term', key: normalize(name), content: normalize(body) }];
  });
  const search = normalize(query.trim());
  const link = (q: string) => escape('/ui/board?' + new URLSearchParams({project:current,q}) + '#glossary');
  const entries = terms.map(term => {
    const related = new Set<string>();
    for (const other of terms) {
      if (other.key !== term.key && term.content.includes(other.key)) related.add(other.name);
    }
    const links = Array.from(related, name => `<a href="${link(name)}">${escape(name)}</a>`).join(' ');
    const status = term.proposed ? '<span class="badge proposed">提案中</span>' : '<span class="badge">確定</span>';
    const excerpt = term.body.trim().split(/\r?\n/u,1)[0];
    return `<details><summary><b>${escape(term.name)}</b>${status}
      <span class="excerpt">${escape(excerpt)}</span></summary>
      <div class="definition"><p>${escape(term.body)}</p>
      ${links ? `<nav aria-label="Related terms"><small>Related terms</small>${links}</nav>` : ''}</div></details>`;
  }).join('');
  return `<section id="glossary" aria-labelledby="glossary-title">
    <div class="board-row"><h2 id="glossary-title">Glossary <small>${terms.length}</small></h2>
    <form method="get" action="/ui/board#glossary" role="search">
      <input type="hidden" name="project" value="${escape(current)}">
      <input type="search" name="q" value="${escape(query)}" aria-label="用語と本文を検索" placeholder="用語と本文を検索">
      <button>検索</button>${search ? `<a href="${link('')}">すべて表示</a>` : ''}
    </form></div>
    ${entries || (search ? '<p>一致する用語はありません。</p>' : '<p>用語はまだありません。</p>')}
  </section>`;
}
