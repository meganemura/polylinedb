import { faceSvg, type FaceState } from '../../faces/index.ts';
import type { teamBoard } from '../../records/index.ts';
import { escape } from './html.ts';

type Agent = Awaited<ReturnType<typeof teamBoard>>['agents'][number];

// Only an explicit owner marker calls for the owner's attention. A stale
// check is not evidence that work finished or failed.
export function agentDisplay(agent: Agent, cutoff: number): { state: FaceState; label: string } {
  if (agent.standby) {
    if (agent.request_since != null) return { state:'waiting', label:Number(agent.request_since) <= cutoff ? '呼び出しが必要' : '依頼あり' };
    return { state:'idle', label:'待機中' };
  }
  if (!(Number(agent.last_check) >= cutoff)) return { state: 'offline', label: '状況未確認' };
  if (/^オーナー確認[：:]/u.test(String(agent.blocker))) return { state: 'waiting', label: 'オーナー待ち' };
  if (agent.blocker) return { state: 'thinking', label: '相談中' };
  return String(agent.task ?? '').trim() ? { state: 'working', label: '作業中' } : { state: 'idle', label: '接続中' };
}

export function agentFace(name: string, display: ReturnType<typeof agentDisplay>, size: 16 | 24) {
  return faceSvg({ name, state: display.state, title: display.label, size, motion: size === 16 ? 'hover' : 'auto' });
}

export function roster(board: Awaited<ReturnType<typeof teamBoard>>, project: string, selected?: string, cutoff = Date.now() - 15 * 60_000): string {
  if (!board.agents.length) return '';
  const order: FaceState[] = ['waiting','thinking','working','idle','offline'];
  const links = board.agents.map(a => ({name:String(a.name), display:agentDisplay(a,cutoff)}))
    .sort((a,b) => order.indexOf(a.display.state) - order.indexOf(b.display.state))
    .map(({name,display}) => {
      const href = '/ui/board?project=' + encodeURIComponent(project) + '&amp;agent=' + encodeURIComponent(name);
      return `<a href="${href}" data-state="${display.label}"${selected === name ? ' aria-current="page"' : ''}>
        <span aria-hidden="true">${agentFace(name,display,24)}</span><b>${escape(name)}</b><small>${display.label}</small></a>`;
    });
  return `<nav class="roster" aria-label="エージェント">${links.join('')}</nav>`;
}

export function departmentLinks(board: Awaited<ReturnType<typeof teamBoard>>, project: string): string {
  const target = '/ui/board?project=' + encodeURIComponent(project);
  const assigned = new Set(board.members.map(m => m.name));
  function departments(parent: string | null): string {
    return board.roles.filter(r => r.parent === parent).map(role => {
      const name = String(role.role);
      const children = departments(name);
      return `<li><a href="${target}#dept-${encodeURIComponent(name)}">${escape(name)}</a>${children ? '<ul>'+children+'</ul>' : ''}</li>`;
    }).join('');
  }
  const others = board.agents.some(a => !assigned.has(a.name)) ? `<li><a href="${target}#unassigned">未所属</a></li>` : '';
  const links = departments(null) + others;
  return `<nav class="context-links" aria-label="部署">${links ? '<ul>'+links+'</ul>' : '<p>部署はまだありません</p>'}</nav>`;
}
