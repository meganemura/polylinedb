import type { teamBoard } from '../../records/index.ts';
import { escape } from './html.ts';

export function roster(board: Awaited<ReturnType<typeof teamBoard>>, project: string, selected?: string): string {
  const cutoff = Date.now() - 15 * 60_000;
  const agents = new Map(board.agents.map(a => [a.name, a]));
  const assigned = new Set(board.members.map(m => m.name));
  const members = groupBy(board.members, m => m.role);
  const children = groupBy(board.roles, r => r.parent);

  function person(agent: typeof board.agents[number], leader = false) {
    const name = String(agent.name);
    const recent = Number(agent.last_check) >= cutoff;
    const state = agent.blocker ? '相談中' : !recent ? '状況未確認' : String(agent.task ?? '').trim() ? '作業中' : '待機中';
    const href = '/ui/board?project=' + encodeURIComponent(project) + '&amp;agent=' + encodeURIComponent(name);
    return `<a href="${href}" data-state="${state}"${selected === name ? ' aria-current="page"' : ''}>
      <b>${escape(name)}</b><small>${state}</small>${leader ? '<span>リーダー</span>' : ''}</a>`;
  }

  function departments(parent: string | null): string {
    return (children.get(parent) ?? []).map(role => {
      const name = escape(String(role.role));
      const people = (members.get(role.role) ?? []).map(m => agents.get(m.name)).filter(a => a !== undefined)
        .sort((a,b) => Number(b.name === role.leader) - Number(a.name === role.leader));
      const links = people.map(a => person(a, a.name === role.leader)).join('');
      return `<details open data-section="${name}"><summary>${name}${links?'':' · 担当者なし'}</summary>
        ${links}${departments(String(role.role))}</details>`;
    }).join('');
  }

  const others = board.agents.filter(a => !assigned.has(a.name)).map(a => person(a)).join('');
  const unassigned = others ? `<details open data-section=""><summary>未所属</summary>${others}</details>` : '';
  return `<nav class="roster" aria-label="部署とメンバー">${departments(null) + unassigned || '<p>部署・メンバー未登録</p>'}</nav>`;
}
function groupBy<T, K>(rows: readonly T[], key: (row: T) => K) {
  const groups = new Map<K, T[]>();
  for (const row of rows) {
    const id = key(row);
    const group = groups.get(id);
    if (group) group.push(row);
    else groups.set(id, [row]);
  }
  return groups;
}
