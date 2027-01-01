import { faceSvg, type FaceState } from '../../faces/index.ts';
import { teamBoard } from '../../records/index.ts';
import { escape } from './html.ts';

// What stays the same about an agent on every page: its face and its product.
type Look = { slot?: number; kind: string };

// Read the saved identity independently of activity or display order.
export async function visualBoard(db:Parameters<typeof teamBoard>[0], project:string) {
  const [board,[faces]] = await Promise.all([teamBoard(db,project),db.batch([{
    sql:'SELECT a.name,a.kind,f.slot FROM agent_tags a LEFT JOIN agent_faces f ON f.agent=a.id WHERE a.project=?',params:[project],
  }])]);
  const looks = new Map(faces.rows.map(row=>[String(row.name),{slot:row.slot===null ? undefined : Number(row.slot),kind:String(row.kind)}]));
  return {...board,looks};
}

type Agent = Awaited<ReturnType<typeof teamBoard>>['agents'][number];

// A pause is declared by the member with this standby prefix, or recorded by a
// leader above, whose name and time stand on a second line. The board never
// infers one from free text or from silence. The next reported task clears it.
export const isPaused = (agent: Agent) => /^休止中[：:]/u.test(String(agent.standby ?? ''));

// Only an explicit owner marker calls for the owner's attention. A stale
// check is not evidence that work finished or failed.
export function agentDisplay(agent: Agent, cutoff: number): { state: FaceState; label: string } {
  if (isPaused(agent)) return { state:'offline', label:'休止中' };
  if (agent.standby) {
    if (agent.request_since != null) {
      const scheduled = Number(agent.next_check) > Date.now();
      if (Number(agent.request_since) > cutoff) return {state:'thinking',label:scheduled?'次の確認で対応':'依頼の対応待ち'};
      const wake = String(agent.standby);
      if (/^オーナーのみ[：:]/u.test(wake)) return {state:'waiting',label:'オーナーが呼ぶ番'};
      if (/^司令室[：:]/u.test(wake)) return {state:'thinking',label:'司令室が対応'};
      return {state:'thinking',label:scheduled?'次の確認で対応':'依頼の対応待ち'};
    }
    return { state:'idle', label:'待機中' };
  }
  if (!(Number(agent.last_check) >= cutoff)) return { state: 'offline', label: '状況未確認' };
  if (/^オーナー確認[：:]/u.test(String(agent.blocker))) return { state: 'waiting', label: 'オーナー待ち' };
  if (agent.blocker) return { state: 'thinking', label: /^部署内[：:]/u.test(String(agent.blocker)) ? '相談中' : '待ち' };
  return String(agent.task ?? '').trim() ? { state: 'working', label: '作業中' } : { state: 'idle', label: '接続中' };
}

export function agentFace(name: string, display: ReturnType<typeof agentDisplay>, size: 16 | 24, look: Look = { kind: 'unknown' }) {
  return faceSvg({ name, ...look, state: display.state, title: display.label, size, motion: size === 16 ? 'hover' : 'auto' });
}

export function roster(board: Awaited<ReturnType<typeof visualBoard>>, project: string, selected?: string, cutoff = Date.now() - 15 * 60_000): string {
  if (!board.agents.length) return '';
  const states: FaceState[] = ['waiting','thinking','working','idle','offline'], kinds = ['claude','codex','grok','antigravity'];
  const rank = (list: readonly string[], value: string) => (list.indexOf(value)+list.length+1) % (list.length+1);
  const people = board.agents.map(a => {
    const name = String(a.name), display = agentDisplay(a,cutoff), look = board.looks.get(name);
    return {name,display,look,paused:isPaused(a),state:states.indexOf(display.state),kind:rank(kinds,look?.kind ?? '')};
  }).sort((a,b) => a.state-b.state || a.kind-b.kind || (a.name < b.name ? -1 : 1));
  // People who rest stand in a row of their own, so the first row holds only people who may act.
  const row = (paused: boolean) => {
    const group = people.filter(person => person.paused === paused);
    return group.length ? `<div class="roster-row${paused ? ' resting' : ''}">${paused ? `<span class="roster-count">x${group.length} Paused</span>` : ''}${group.map(({name,display,look}) => {
      // Only the face shows. Its name and state stay for the pointer and for a screen reader.
      const label = escape(name)+' · '+display.label;
      return `<a href="/ui/board?project=${encodeURIComponent(project)}&amp;agent=${encodeURIComponent(name)}" data-state="${display.label}" title="${label}" aria-label="${label}"${selected === name ? ' aria-current="page"' : ''}><span aria-hidden="true">${agentFace(name,display,24,look)}</span></a>`;
    }).join('')}</div>` : '';
  };
  return `<nav class="roster" aria-label="Agents in this project"><span class="roster-count">x${people.length} Agents</span><div>${row(false)}${row(true)}</div></nav>`;
}

export function departmentLinks(board: Awaited<ReturnType<typeof teamBoard>>, project: string): string {
  const target = '/ui/board?project=' + encodeURIComponent(project);
  const assigned = new Set(board.members.map(m => m.name));
  function departments(parent: string | null): string {
    return board.roles.filter(r => r.parent === parent).map(role => {
      const name = String(role.role);
      const children = departments(name);
      return `<li><a href="${target}&amp;dept=${encodeURIComponent(name)}">${escape(name)}</a>${children ? '<ul>'+children+'</ul>' : ''}</li>`;
    }).join('');
  }
  const others = board.agents.some(a => !assigned.has(a.name)) ? `<li><a href="${target}#unassigned">No department</a></li>` : '';
  const links = departments(null) + others;
  return `<nav class="context-links" aria-label="Departments">${links ? '<ul>'+links+'</ul>' : '<p>No departments yet</p>'}</nav>`;
}
