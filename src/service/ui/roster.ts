import { faceSvg, productName, type FaceState } from '../../faces/index.ts';
import { ownerAction, teamBoard } from '../../records/index.ts';
import { compactTime, escape } from './html.ts';

// What stays the same about an agent on every page: its face and its product.
// `seen` is the first time the records show the agent at work. No table keeps when it registered or started.
type Look = { slot?: number; kind: string; seen?: number };

// Read the saved identity independently of activity or display order.
export async function visualBoard(db:Parameters<typeof teamBoard>[0], project:string) {
  const [board,[faces]] = await Promise.all([teamBoard(db,project),db.batch([{
    sql:`SELECT a.name,a.kind,f.slot,
      (SELECT sent_at FROM room_messages WHERE writer=a.id ORDER BY id LIMIT 1) AS wrote,
      (SELECT min(reported_at) FROM agent_sessions s WHERE s.project=a.project AND s.name=a.name) AS reported
      FROM agent_tags a LEFT JOIN agent_faces f ON f.agent=a.id WHERE a.project=?`,params:[project],
  }])]);
  const looks = new Map<string,Look>(faces.rows.map(row=>{
    const times = [row.wrote,row.reported].filter(time=>time!=null).map(Number);
    return [String(row.name),{slot:row.slot===null ? undefined : Number(row.slot),kind:String(row.kind),seen:times.length ? Math.min(...times) : undefined}];
  }));
  return {...board,looks};
}

type Agent = Awaited<ReturnType<typeof teamBoard>>['agents'][number];

// A pause is declared by the member with this standby prefix, or recorded by a
// leader above, whose name and time stand on a second line. The board never
// infers one from free text or from silence. The next reported task clears it.
export const isPaused = (agent: Agent) => /^休止中[：:]/u.test(String(agent.standby ?? ''));

// What a member on standby waits for, as it wrote it itself when it stopped. Any
// other text stays plain standby, since a guess here would look like a report.
const reasons: [RegExp,ReturnType<typeof agentDisplay>][] = [
  [/^オーナーのみ[：:]/u,{state:'waiting',label:'オーナー確認待ち'}],
  [/^(?:呼ばれ待ち|Mission Control|司令室)[：:]/u,{state:'idle',label:'呼び出し待ち'}],
  [/^結果待ち[：:]/u,{state:'thinking',label:'結果待ち'}],
  [/^手空き[：:]/u,{state:'idle',label:'空き'}],
];

// Only an explicit owner marker calls for the owner's attention. A stale
// check is not evidence that work finished or failed.
export function agentDisplay(agent: Agent, cutoff: number): { state: FaceState; label: string } {
  if (isPaused(agent)) return { state:'offline', label:'休止中' };
  if (agent.standby) {
    if (agent.request_since != null) {
      const scheduled = Number(agent.next_check) > Date.now();
      if (Number(agent.request_since) > cutoff) return {state:'thinking',label:scheduled?'次回確認で対応':'依頼対応待ち'};
      const wake = String(agent.standby);
      if (/^オーナーのみ[：:]/u.test(wake)) return {state:'waiting',label:'オーナー対応待ち'};
      if (/^(?:Mission Control|司令室)[：:]/u.test(wake)) return {state:'thinking',label:'Mission Control が対応'};
      return {state:'thinking',label:scheduled?'次回確認で対応':'依頼対応待ち'};
    }
    return reasons.find(([prefix]) => prefix.test(String(agent.standby)))?.[1] ?? { state:'idle', label:'待機中' };
  }
  if (!(Number(agent.last_check) >= cutoff)) return { state: 'offline', label: '未確認' };
  if (/^オーナー確認[：:]/u.test(String(agent.blocker))) return { state: 'waiting', label: 'オーナー確認待ち' };
  if (agent.blocker) return { state: 'thinking', label: /^部署内[：:]/u.test(String(agent.blocker)) ? '回答待ち' : 'ブロック中' };
  // A recent check without a task says only that the member was there. It may be at work, so no state is claimed for it.
  return String(agent.task ?? '').trim() ? { state: 'working', label: '作業中' } : { state: 'idle', label: '記入なし' };
}

// Only someone at work, or someone the owner has to answer, moves without being pointed at.
const lively = (display: ReturnType<typeof agentDisplay>) => display.state === 'working' || display.state === 'waiting';

export function agentFace(name: string, display: ReturnType<typeof agentDisplay>, size: 16 | 24, look: Look = { kind: 'unknown' }) {
  return faceSvg({ name, slot: look.slot, kind: look.kind, state: display.state, title: display.label, size, motion: size === 16 || !lively(display) ? 'hover' : 'auto' });
}

type Board = Awaited<ReturnType<typeof visualBoard>>;
// The header names each group with its count, so the difference never rests on color or motion alone.
const groups = ['Working','Waiting for you','Waiting','No task given','On call','Free','Not seen','Paused'] as const;
function groupOf(display: ReturnType<typeof agentDisplay>, paused: boolean): typeof groups[number] {
  if (paused) return 'Paused';
  if (display.state === 'working') return 'Working';
  if (display.state === 'waiting') return 'Waiting for you';
  if (display.state === 'offline') return 'Not seen';
  return display.label === '呼び出し待ち' ? 'On call' : display.label === '空き' ? 'Free' : display.label === '記入なし' ? 'No task given' : 'Waiting';
}
const kinds: readonly string[] = ['claude','codex','grok','antigravity'];
// A value outside the list comes last.
const rank = (list: readonly string[], value: string) => (list.indexOf(value)+list.length+1) % (list.length+1);

/** The agents of a board in the one order every list of faces uses: what they do, then product, then name. */
function sorted(board: Pick<Board,'agents'|'looks'>, cutoff: number) {
  return board.agents.map(a => {
    const name = String(a.name), look = board.looks.get(name), display = agentDisplay(a,cutoff), paused = isPaused(a);
    return {agent:a,name,display,look,kind:look?.kind ?? 'unknown',paused,group:groupOf(display,paused)};
  }).sort((a,b) => rank(groups,a.group)-rank(groups,b.group) || rank(kinds,a.kind)-rank(kinds,b.kind) || (a.name < b.name ? -1 : 1));
}
type Person = ReturnType<typeof sorted>[number];
const agentHref = (project: string, name: string) => `/ui/board?project=${encodeURIComponent(project)}&amp;agent=${encodeURIComponent(name)}`;
const counted = (count: number, label: string) => `<span class="roster-count"><b>x${count}</b> ${label}</span>`;

// Only the face shows. The panel script turns the title into a tip that also follows the keyboard.
function faceLink({agent,name,display,look,kind}: Person, project: string, selected = false, leads = false): string {
  const action = display.state === 'waiting' ? ownerAction(String(agent.standby || agent.blocker)) : null;
  const words = [display.label,productName(kind) || '種類未登録',name,...(leads ? ['リーダー'] : [])].map(escape);
  const label = [name,...(leads ? ['リーダー'] : []),display.label,productName(kind),...(action ? [action.question,action.destination] : [])].filter(Boolean).map(escape).join(' · ');
  if (action) words.push(escape(action.question),escape(action.destination));
  const destination = action?.href ? ' data-action="'+escape(action.href)+'" data-host="'+escape(action.destination)+'"' : '';
  return `<a class="face-link${lively(display) ? '' : ' still'}" href="${agentHref(project,name)}" data-state="${display.label}"${destination} title="${words.join('&#10;')}" aria-label="${label}"${selected ? ' aria-current="page"' : ''}><span aria-hidden="true">${agentFace(name,display,24,look)}${leads ? '<span class="leads">★</span>' : ''}</span></a>`;
}

export function roster(board: Board, project: string, selected?: string, cutoff = Date.now() - 15 * 60_000): string {
  if (!board.agents.length) return '';
  const people = sorted(board,cutoff);
  // People who rest stand in a row of their own, so the first row holds only people who may act.
  const row = (paused: boolean) => {
    const shown = groups.filter(group => (group === 'Paused') === paused).map(group => {
      const members = people.filter(person => person.group === group);
      return members.length ? `<span class="roster-group${group === 'Working' ? ' on' : ''}">${counted(members.length,group)}${members.map(person => faceLink(person,project,selected === person.name)).join('')}</span>` : '';
    }).join('');
    return shown && `<div class="roster-row${paused ? ' resting' : ''}">${shown}</div>`;
  };
  return `<nav class="roster" aria-label="Agents in this project">${counted(people.length,'Agents')}<div>${row(false)}${row(true)}</div></nav>`;
}

/** The agents who carry one mission. Departments below carry their own, so nobody is counted for the one above. */
export function crew(board: Board, project: string, role: string, cutoff = Date.now() - 15 * 60_000): string {
  const names = new Set(board.members.filter(member => member.role === role).map(member => String(member.name)));
  const leader = board.roles.find(one => one.role === role)?.leader;
  const people = sorted(board,cutoff).filter(person => names.has(person.name));
  const row = (paused: boolean) => {
    const group = people.filter(person => person.paused === paused);
    return paused && !group.length ? '' : `<div class="crew${paused ? ' resting' : ''}">${counted(group.length,paused ? 'Paused' : 'Agents')}${group.map(person => faceLink(person,project,false,person.name === leader)).join('')}</div>`;
  };
  return row(false)+row(true);
}

/** The faces inside a department's card, one row for each group the header names, so nobody at work stands among those who wait. */
export function cardFaces(board: Board | null, agents: readonly Agent[], leader: unknown, cutoff: number): string {
  const people = sorted({agents:[...agents],looks:board?.looks ?? new Map()},cutoff);
  const chip = ({name,display,look}: Person) => {
    const leads = name === leader, label = name+(leads ? ' · リーダー' : '')+' · '+display.label;
    return `<span class="face-chip${lively(display) ? '' : ' still'}">${agentFace(name,{...display,label},24,look)}${leads ? '<span class="leads" aria-hidden="true">★</span>' : ''}<span class="face-name" aria-hidden="true">${escape(name)}</span></span>`;
  };
  return groups.map(group => {
    // The leader comes first in its row, whatever its product.
    const members = people.filter(person => person.group === group).sort((a,b) => Number(b.name === leader)-Number(a.name === leader));
    const kind = group === 'Working' ? ' on' : group === 'Paused' ? ' resting' : '';
    return members.length ? `<span class="faces${kind}">${counted(members.length,group)}${members.map(chip).join('')}</span>` : '';
  }).join('');
}

// What an agent wrote about itself, without the words that only choose its group.
function report(agent: Agent): string {
  const text = agent.standby ? String(agent.standby).split('\n')[0]!.replace(/^(?:休止中|オーナーのみ|呼ばれ待ち|Mission Control|司令室|結果待ち|手空き)[：:]\s*/u,'') : String(agent.blocker || agent.task || '');
  return text.trim();
}

/** Every agent of a project, one to a row: one group for each product, the newest first, and those who rest last. */
export function agentList(board: Board, project: string, zone: string, cutoff = Date.now() - 15 * 60_000): string {
  const products = new Map<string,Person[]>();
  for (const person of sorted(board,cutoff)) products.set(person.kind,[...products.get(person.kind) ?? [],person]);
  const item = ({name,display,look,paused,agent}: Person) => {
    const roles = board.members.filter(member => member.name === name).map(member => String(member.role)).join('・') || 'No department';
    return `<li class="${paused ? 'resting' : lively(display) ? 'on' : 'still'}"><a href="${agentHref(project,name)}"><span aria-hidden="true">${agentFace(name,display,24,look)}</span>
      <b>${escape(name)}</b><span class="of">${escape(roles)}</span><span class="state">${display.label}</span><span class="doing">${escape(report(agent))}</span><small>${
      look?.seen === undefined ? '' : 'first seen '+escape(compactTime(look.seen/1000,zone))}</small></a></li>`;
  };
  return [...products].sort(([a],[b]) => rank(kinds,a)-rank(kinds,b) || (a < b ? -1 : 1)).map(([kind,people]) =>
    `<section class="agent-list"><h2>${escape(productName(kind) || 'Other')} <small>x${people.length}</small></h2><ul>${people.sort((a,b) =>
      Number(a.paused)-Number(b.paused) || (b.look?.seen ?? 0)-(a.look?.seen ?? 0)).map(item).join('')}</ul></section>`).join('') || '<p>No agents yet</p>';
}

/** The people of one department as they stand at its workbench: those at work behind it, everybody else beside it. */
export function benchFaces(board: Board, project: string, role: string, cutoff = Date.now() - 15 * 60_000): { working: string[]; beside: string[] } {
  const names = new Set(board.members.filter(member => member.role === role).map(member => String(member.name)));
  const people = sorted(board,cutoff).filter(person => names.has(person.name));
  const face = ({name,display,look,kind}: Person, size: number) => `<a class="tipped" href="${agentHref(project,name)}" title="${escape(display.label)}&#10;${escape(name)}" aria-label="${escape(name)}、${escape(display.label)}">${
    faceSvg({name,slot:look?.slot,kind,state:display.state,title:name,size,motion:'hover'})}</a>`;
  const at = (working: boolean, size: number) => people.filter(person => (person.display.state === 'working') === working).map(person => face(person,size));
  return {working:at(true,36),beside:at(false,28)};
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
