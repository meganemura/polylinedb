/** Links inside text that agents wrote. Everything else in it stays escaped text. */
import { escape, issueHref } from './html.ts';
import type { SqlExecutor } from '../../records/persistence/persistence.ts';

const ids = /\b[a-z][a-z0-9]{0,15}-[1-9]\d*(?:\.\d+)*\b/g;

// Words such as utf-8 look like ticket ids, so only a stored one gets a link.
export async function knownIssues(db: SqlExecutor, texts: readonly string[]): Promise<Set<string>> {
  const candidates = [...new Set(texts.flatMap(value=>value.match(ids) ?? []))];
  if (!candidates.length) return new Set();
  const [found] = await db.batch([{sql:'SELECT id FROM issues WHERE id IN (SELECT value FROM json_each(?))',params:[JSON.stringify(candidates)]}]);
  return new Set(found.rows.map(row=>String(row.id)));
}

// `mention` gives the page of a registered agent, or nothing for an unknown name.
export function linkText(value: string, issues: ReadonlySet<string>, mention: (name: string) => string | undefined = () => undefined): string {
  return value.split(/(https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/[1-9]\d*\b|(?<![\w@.])@[a-z0-9](?:[a-z0-9._-]*[a-z0-9_-])?|\b[a-z][a-z0-9]{0,15}-[1-9]\d*(?:\.\d+)*\b)/g)
    .map((part,index)=>{
      if (index%2===0) return escape(part);
      if (part.startsWith('https:')) return `<a href="${escape(part)}">PR #${part.split('/').at(-1)}</a>`;
      if (part.startsWith('@')) {
        const href = mention(part.slice(1));
        return href ? `<a class="at" href="${href}">${escape(part)}</a>` : escape(part);
      }
      return issues.has(part) ? `<a href="${issueHref(part)}">${escape(part)}</a>` : escape(part);
    }).join('');
}
