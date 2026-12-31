import { faceSvg, type FaceState } from '../../faces/index.ts';
import type { teamBoard } from '../../records/index.ts';
import { escape } from './html.ts';

type Agent = Awaited<ReturnType<typeof teamBoard>>['agents'][number];

// Only an explicit owner marker calls for the owner's attention. A stale
// check is not evidence that work finished or failed.
export function agentDisplay(agent: Agent, cutoff: number): { state: FaceState; label: string } {
  if (/^オーナー確認[：:]/u.test(String(agent.blocker))) return { state: 'waiting', label: 'オーナー待ち' };
  if (agent.blocker) return { state: 'thinking', label: '相談中' };
  if (!(Number(agent.last_check) >= cutoff)) return { state: 'offline', label: '状況未確認' };
  return String(agent.task ?? '').trim() ? { state: 'working', label: '作業中' } : { state: 'idle', label: '待機中' };
}

export function agentFace(name: string, display: ReturnType<typeof agentDisplay>, size: 16 | 24) {
  return faceSvg({ name, state: display.state, title: display.label, size, motion: size === 16 ? 'hover' : 'auto' });
}

export function roster(board: Awaited<ReturnType<typeof teamBoard>>, project: string, selected?: string, cutoff = Date.now() - 15 * 60_000): string {
  const agents = new Map(board.agents.map(a => [a.name, a]));
  const assigned = new Set(board.members.map(m => m.name));
  const members = groupBy(board.members, m => m.role);
  const children = groupBy(board.roles, r => r.parent);

  function person(agent: typeof board.agents[number], leader = false) {
    const name = String(agent.name);
    const display = agentDisplay(agent, cutoff);
    const href = '/ui/board?project=' + encodeURIComponent(project) + '&amp;agent=' + encodeURIComponent(name);
    return `<a href="${href}" data-state="${display.label}"${selected === name ? ' aria-current="page"' : ''}>
      <span aria-hidden="true">${agentFace(name, display, 16)}</span><b>${escape(name)}</b><small>${display.label}</small>${leader ? '<span>リーダー</span>' : ''}</a>`;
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
