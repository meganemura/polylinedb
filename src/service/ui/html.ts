import { rosterStyles } from './panel.ts';
/** Shared /ui text rules and markup: escaping, titles, times, chips, form parts, and the page chrome. Reads and writes stay in the page and write modules. */
import type { Actor, Issue, Status } from '../../records/index.ts';
import { quickAdd } from './quick-add.ts';
import { faviconHref, faviconPngHref, pageScript, palette, speculationRules, sprite, styles, type IconName } from './assets.ts';

/** What the Dispatch button shows: ready to press, shown but unavailable, or not shown. The host decides; the pages only draw it. */
export type DispatchControl = 'ready' | 'unavailable' | 'hidden';
/** What one Dispatch press did, as the host reports it back to the write that rendered the answer. */
export type DispatchOutcome =
  | { kind: 'sent' }
  | { kind: 'already_sent'; phase: 'in_flight' | 'delivered' }
  | { kind: 'retried'; delivered: boolean }
  | { kind: 'not_sent' }
  | { kind: 'conflict' }
  | { kind: 'unavailable' }
  | { kind: 'not_permitted' }
  | { kind: 'not_found' }
  | { kind: 'invalid_form' };

/** human sees every control; agent sees no Dispatch; reader sees no form. The POST handlers check again. */
export type ViewerRole = 'human' | 'agent' | 'reader';
/** One thing only the owner can settle: a ticket, an agent's question to the owner, or an opening nobody else may approve. */
export type OwnerItem = { destination?: string; href: string; source: string; text: string; context: string; action: string };
export type Viewer = { owner?: readonly OwnerItem[]; zone?: string; strip?: string; panel?: string; panelProject?: string; /** The owner's open tasks. Set for the person who may change them. */ tasks?: number; /** The short name of the store this page reads. */ store?: string; roomsAvailable?: boolean; boardAvailable?: boolean; actor: Actor; role: ViewerRole; dispatch: DispatchControl; labels: ReadonlyMap<string, string>; now: number };

export const canWrite = (viewer: Viewer): boolean => viewer.role !== 'reader';
export const canDispatch = (viewer: Viewer): boolean => viewer.dispatch !== 'hidden';
/** The person the You lane belongs to, as the viewer reads it. */
export const whose = (viewer: Viewer): string => viewer.role === 'human' ? 'you' : 'the owner';

const escapes: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export function escape(value: string): string {
  return value.replace(/[&<>"']/g, character => escapes[character] ?? character);
}

// Some owner issues open with a marker line such as 要対応（owner-action）; the request itself is on the next line.
const ownerMarker = /^#*\s*(?:要対応|判断待ち)[（(][^（()）]*[）)]。?$/;

function titleLines(body: string): { lines: string[]; title: number; marker: number } {
  const lines = body.split('\n');
  const filled = lines.flatMap((line, index) => line.trim() ? [index] : []);
  const first = filled[0] ?? -1;
  const next = filled[1];
  if (first >= 0 && next !== undefined && ownerMarker.test(lines[first]!.trim())) return { lines, title: next, marker: first };
  return { lines, title: first, marker: -1 };
}

export function title(body: string): string {
  const { lines, title: index } = titleLines(body);
  const line = index < 0 ? '' : lines[index]!.trim();
  return line.replace(/^#+\s*/, '') || line;
}

// The issue page keeps a skipped owner marker as the first body line, so the reader still sees it is an owner item.
export function bodyAfterTitle(body: string): string {
  const { lines, title: index, marker } = titleLines(body);
  if (index < 0) return '';
  const rest = lines.slice(index + 1);
  return (marker < 0 ? rest : [lines[marker]!.trim(), ...rest]).join('\n');
}

const ownerPrefix = /^Owner (?:action|decision) for [^:]+:\s*/;
/** A title cut on a word boundary for a sentence, without an "Owner action for X:" prefix. */
export function shortTitle(body: string, limit = 52): string {
  const text = title(body).replace(ownerPrefix, '');
  const points = Array.from(text);
  if (points.length <= limit) return text;
  const cut = points.slice(0, limit).join('');
  const space = cut.lastIndexOf(' ');
  return `${(space > limit / 2 ? cut.slice(0, space) : cut).replace(/[,:;(]+$/, '')}…`;
}

/** A sentence ends with one stop, even when the title already has one. */
export function sentence(text: string): string {
  return /[.…?!。]$/.test(text) ? text : `${text}.`;
}

const japanese = /[぀-ヿ一-鿿]/;
/** lang="ja" on a string with kana or kanji, so the browser picks Japanese glyphs and line breaks. */
export function lang(text: string): string {
  return japanese.test(text) ? ' lang="ja"' : '';
}

// Keep the existing deterministic JST output. Other zones use the offset at
// the instant being shown, so a page can span two different DST offsets.
export const zoneLabel = (zone = 'Asia/Tokyo'): string => zone === 'Asia/Tokyo' ? 'JST' : zone;

// Keep only the last formatter. No per-request data or growing map of user inputs.
let lastClock: {zone:string; formatter:Intl.DateTimeFormat} | undefined;
/** The calendar day at these seconds in the viewer's zone, as 2027-01-10. */
export const localDay = (seconds: number, zone?: string): string => localMinute(seconds, zone).slice(0, 10);
function localMinute(seconds: number, zone = 'Asia/Tokyo'): string {
  if (zone === 'Asia/Tokyo') return new Date(seconds * 1000 + 9 * 3600_000).toISOString().slice(0,16);
  const formatter = lastClock?.zone === zone ? lastClock.formatter : new Intl.DateTimeFormat('en-US', {
    timeZone: zone, calendar: 'gregory', numberingSystem: 'latn', hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  });
  lastClock = {zone,formatter};
  const parts = Object.fromEntries(formatter.formatToParts(seconds * 1000).map(p => [p.type, p.value]));
  return `${parts.year.padStart(4,'0')}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}

// A clock can turn back by a half hour as well as a whole hour. Check
// offsets on both sides and require a second instant with the same wall time.
function repeatedOffset(seconds: number, zone: string | undefined, local: string): string {
  if (!zone || zone === 'Asia/Tokyo' || zone === 'UTC' || Math.abs(seconds) > 8.64e12 - 172800) return '';
  const minute = Math.floor(seconds / 60);
  const wall = Date.parse(local + ':00Z') / 60000;
  if (!Number.isFinite(wall)) return '';
  const offset = wall - minute;
  for (const delta of [-1440,1440]) {
    const nearby = localMinute((minute + delta) * 60, zone);
    const other = Date.parse(nearby + ':00Z') / 60000 - minute - delta;
    if (Number.isFinite(other) && other !== offset && localMinute((wall - other) * 60, zone) === local) {
      const absolute = Math.abs(offset);
      return ' UTC' + (offset < 0 ? '-' : '+') + String(Math.floor(absolute / 60)).padStart(2,'0')
        + ':' + String(absolute % 60).padStart(2,'0');
    }
  }
  return '';
}

export function japanTime(iso: string, zone?: string): string {
  const time = Date.parse(iso);
  if (Number.isNaN(time)) return iso;
  return fullTime(time / 1000, zone);
}
export const secondsOf = (iso: string): number => Math.floor(Date.parse(iso) / 1000);
// A stored time that does not parse is shown as unknown rather than failing the whole page.
export function clockTime(seconds: number, zone?: string): string {
  if (!Number.isFinite(seconds)) return 'unknown time';
  const local = localMinute(seconds, zone);
  return local.slice(11) + repeatedOffset(seconds, zone, local);
}
export function fullTime(seconds: number, zone?: string): string {
  if (!Number.isFinite(seconds)) return 'an unknown time';
  const local = localMinute(seconds, zone);
  return local.replace('T', ' ') + ' ' + zoneLabel(zone) + repeatedOffset(seconds, zone, local);
}
export function compactTime(seconds: number, zone?: string, now = Date.now() / 1000): string {
  if (!Number.isFinite(seconds)) return 'unknown time';
  const local = localMinute(seconds, zone);
  const suffix = repeatedOffset(seconds, zone, local);
  const today = localMinute(now, zone);
  if (local.slice(0, 10) === today.slice(0, 10)) return local.slice(11) + suffix;
  const start = local.slice(0, 4) === today.slice(0, 4) ? 5 : 0;
  return local.slice(start).replace('T', ' ') + suffix;
}
export function listTime(seconds: number, viewer: Viewer): string {
  return zoneLabel(viewer.zone) === 'JST' ? fullTime(seconds) : compactTime(seconds, viewer.zone, viewer.now);
}
export function timeTag(seconds: number, text: string): string {
  if (!Number.isFinite(seconds)) return `<time>${escape(text)}</time>`;
  return `<time datetime="${new Date(seconds * 1000).toISOString()}">${escape(text)}</time>`;
}
const weekdays = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export function dateLine(seconds: number, zone?: string): string {
  const local = localMinute(seconds, zone);
  // Use only the calendar fields of the formatted date to get its weekday.
  const day = new Date(local + ':00Z');
  return `${weekdays[day.getUTCDay()]} ${day.getUTCDate()} ${months[day.getUTCMonth()]} · ${local.slice(11)} ${zoneLabel(zone)}`;
}

export function duration(seconds: number): string {
  const s = Math.abs(Math.floor(seconds));
  if (s < 60) return 'under 1 min';
  const minutes = Math.floor(s / 60);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours < 24) return rest === 0 ? `${hours} h` : `${hours} h ${String(rest).padStart(2, '0')} min`;
  const days = Math.floor(hours / 24);
  return days === 1 ? '1 day' : `${days} days`;
}

const numberWords = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve'];
export const numberWord = (count: number): string => numberWords[count] ?? String(count);
export const plural = (count: number, one: string, many: string): string => count === 1 ? one : many;
/** "a", "a and b", "a, b, and c". */
export function joined(words: readonly string[]): string {
  if (words.length <= 1) return words[0] ?? '';
  if (words.length === 2) return `${words[0]} and ${words[1]}`;
  return `${words.slice(0, -1).join(', ')}, and ${words.at(-1)}`;
}

export const person = (viewer: Viewer, actor: string): string => viewer.labels.get(actor) ?? actor;
/** A project shows its last path segment, so an owner handle never fills the row. */
/** The face of a handle: its first letter on one of eight colors picked from the handle, so a persona looks the same everywhere and nothing is stored. */
export function avatar(handle: string): string {
  let hash = 2166136261;
  for (const unit of handle) hash = Math.imul(hash ^ (unit.codePointAt(0) ?? 0), 16777619) >>> 0;
  return `<span class="who-dot av${hash % 8}" aria-hidden="true">${escape(Array.from(handle)[0]?.toUpperCase() ?? '?')}</span>`;
}
export const shortProject = (project: string): string => project.split('/').filter(Boolean).at(-1) ?? project;

export const issueHref = (id: string): string => `/ui/i/${encodeURIComponent(id)}`;
export function projectHref(tool: string | null, project: string): string {
  if (tool === null) return '/ui/projects/' + encodeURIComponent(project);
  return `/ui/p/${encodeURIComponent(tool)}/${project.split('/').map(segment => encodeURIComponent(segment)).join('/')}`;
}

export function icon(name: IconName, small = false): string {
  return `<svg class="i${small ? ' sm' : ''}" aria-hidden="true"><use href="#i-${name}"/></svg>`;
}
export const mono = (id: string): string => `<span class="mono">${escape(id)}</span>`;
export const idLink = (id: string): string => `<a class="mono" href="${escape(issueHref(id))}">${escape(id)}</a>`;

export type Lane = 'you' | 'agents' | 'land' | 'stuck';
const labelLanes: Record<string, Lane> = { 'owner-decision': 'you', 'owner-action': 'you', ready: 'agents', 'main-wait': 'land', 'ready-for-land-queue': 'land' };
/** The labels that move an issue between lanes, in the order chips and filters show them. */
export const workflowLabels = ['owner-decision', 'owner-action', 'ready', 'main-wait', 'main-lock', 'ready-for-land-queue'] as const;

export function labelChip(label: string): string {
  const lane = labelLanes[label];
  if (lane !== undefined) return `<span class="chip c l-${lane}">${escape(label)}</span>`;
  if (label === 'main-lock') return `<span class="chip o">${icon('lock')}main-lock</span>`;
  return `<span class="chip o">${escape(label)}</span>`;
}
export const workflowChips = (issue: Issue): string => workflowLabels.filter(label => issue.labels.includes(label)).map(labelChip).join('');
const statusWords: Record<Status, string> = { open: 'Open', in_progress: 'In progress', deferred: 'Deferred', closed: 'Closed' };
export function statusChip(status: Status): string {
  if (status === 'in_progress') return `<span class="chip c l-agents">${icon('clock')}In progress</span>`;
  if (status === 'closed') return `<span class="chip c l-land">${icon('check')}Closed</span>`;
  return `<span class="chip${status === 'open' ? ' o' : ''}">${statusWords[status]}</span>`;
}
export const statusWord = (status: Status): string => statusWords[status];
export const priorityChip = (priority: number): string => `<span class="chip o">P${priority}</span>`;

export function hidden(fields: Readonly<Record<string, string | number>>): string {
  return Object.entries(fields).map(([name, value]) => `<input type="hidden" name="${escape(name)}" value="${escape(String(value))}">`).join('');
}
export const liveLine = '<p class="live" role="status"></p>';
/** A form the fixed script can send in place. clear: false keeps the typed text after success. */
export function liveForm(action: string, fields: Readonly<Record<string, string | number>>, inner: string, clear = true): string {
  return `<form method="post" action="${escape(action)}" data-live${clear ? '' : ' data-clear="no"'}>${hidden(fields)}${inner}${liveLine}</form>`;
}
export function disclose(label: string, name: IconName, inner: string, ghost = false, open = false): string {
  return `<details class="act"${open ? ' open' : ''}><summary class="btn sm${ghost ? ' ghost' : ''}">${icon(name, true)}${escape(label)}</summary><div class="pane">${inner}</div></details>`;
}

export function lanePanel(options: { lane: Lane | null; icon: IconName; heading: string; count?: number; more?: { href: string; label: string };
  rows: string; empty: string; foot?: string; anchor?: string }): string {
  const id = `h-${options.heading.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}`;
  const body = options.rows === '' ? `<div class="empty">${icon('check')}<span>${escape(options.empty)}</span></div>` : `<ul class="rows">${options.rows}</ul>`;
  const more = options.more === undefined ? '' : `<a class="more" href="${escape(options.more.href)}">${escape(options.more.label)}${icon('chev', true)}</a>`;
  return `<section class="panel${options.lane === null ? '' : ` l-${options.lane}`}"${options.anchor === undefined ? '' : ` id="${options.anchor}"`} aria-labelledby="${id}">`
    + `<div class="panel-head">${options.lane === null ? '' : `<span class="lane-ico">${icon(options.icon)}</span>`}<h2 id="${id}">${escape(options.heading)}</h2>`
    + `${options.count === undefined ? '' : `<span class="count">${options.count}</span>`}${more}</div>${body}${options.foot ?? ''}</section>`;
}

export function pageHead(heading: string, line = ''): string {
  return `<div class="page-head"><h1>${escape(heading)}</h1>${line === '' ? '' : `<p>${line}</p>`}</div>`;
}

export type Tab = 'mine' | 'today' | 'agents' | 'members' | 'team' | 'board' | 'rooms' | 'posts' | 'landing' | 'stuck' | 'projects' | 'issues';
/** Only Today and Stuck carry a number: items on you, and expired claims plus blocked issues. */
export type TabCounts = { today: number; stuck: number };
const tabs: readonly { key: Tab; href: string; label: string; icon: IconName; lane: Lane | null }[] = [
  // The owner's own list stands above everything about the agents.
  { key: 'mine', href: '/ui/my', label: 'My tasks', icon: 'task', lane: null },
  { key: 'board', href: '/ui/board', label: 'Organization', icon: 'board', lane: null },
  // Who works here. The Agents tab of an issue-only store lists claims instead.
  { key: 'members', href: '/ui/members', label: 'Agents', icon: 'agents', lane: null },
  { key: 'rooms', href: '/ui/rooms', label: 'Rooms', icon: 'comment', lane: null },
  { key: 'today', href: '/ui', label: 'Today', icon: 'today', lane: 'you' },
  { key: 'agents', href: '/ui/agents', label: 'Agents', icon: 'agents', lane: 'agents' },
  { key: 'team', href: '/ui/team', label: 'Team', icon: 'team', lane: null },
  { key: 'posts', href: '/ui/posts', label: 'Posts', icon: 'comment', lane: null },
  { key: 'landing', href: '/ui/landing', label: 'Landing', icon: 'land', lane: 'land' },
  { key: 'stuck', href: '/ui/stuck', label: 'Stuck', icon: 'stuck', lane: 'stuck' },
  { key: 'projects', href: '/ui/projects', label: 'Projects', icon: 'projects', lane: null },
  { key: 'issues', href: '', label: 'Issues', icon: 'check', lane: null },
];

// Nothing waiting leaves no text. The whole list is one link away.
function ownerList(items: readonly OwnerItem[], project: string): string {
  if (!items.length) return '';
  const all = `/ui/today?project=${encodeURIComponent(project)}&tasks=1`;
  return `<nav class="owner-items" aria-label="Waiting for you"><a class="pending-link" href="${escape(all)}">Waiting for you <b>${items.length}</b></a>
    <ul>${items.slice(0,5).map(item=>`<li><a href="${escape(item.href)}"><span${item.destination ? ' class="owner-question"' : ''}>${escape(item.text)}</span><small>${escape(item.source)}${item.destination ? ' · '+escape(item.action) : ''}</small></a></li>`).join('')}</ul>${
    items.length>5 ? `<a class="more" href="${escape(all)}">Show all ${items.length}</a>` : ''}</nav>`;
}

export function pageHeader(page: { owner?: readonly OwnerItem[]; tasks?: number; store?: string; strip?: string; panel?: string; project?: string; tab?: Tab; viewer?: Viewer; roomsAvailable?: boolean; counts?: TabCounts }): string {
  const hosted = page.tab === 'board' || page.tab === 'rooms' || page.viewer?.boardAvailable;
  const rooms = page.viewer ? page.viewer.roomsAvailable : page.roomsAvailable;
  const active = hosted && (page.tab === 'agents' || page.tab === 'team') ? 'board' : !hosted && page.tab === 'issues' ? 'projects' : page.tab;
  const scope = page.project ?? page.viewer?.panelProject;
  const panel = page.panel ?? page.viewer?.panel ?? '';
  const owner = page.owner ?? page.viewer?.owner ?? [];
  const tasks = page.tasks ?? page.viewer?.tasks;
  const store = page.store ?? page.viewer?.store ?? '';
  const nav = tabs.filter(({key}) => key === 'mine' ? tasks !== undefined : hosted
    ? key === 'board' || (key === 'issues' && scope) || (key === 'rooms' && rooms) || (key === 'members' && rooms && scope) || key === 'today' || (key === 'projects' && !panel)
    : key !== 'board' && key !== 'rooms' && key !== 'issues' && key !== 'members').map(tab => {
    const label=hosted && tab.key==="today" ? "Outcomes" : tab.label;
    const count = tab.key === 'mine' ? tasks ?? 0 : !hosted && tab.key === "today" ? page.counts?.today ?? 0 : tab.key === 'stuck' ? page.counts?.stuck ?? 0 : 0;
    const badge = count > 0 ? `<span class="n" aria-hidden="true">${count}</span>` : '';
    const path = tab.key === 'issues' && scope ? projectHref(null, scope) : hosted && tab.key === 'today' ? '/ui/today' : tab.href;
    const href = scope && (tab.key !== active || panel) && (tab.key === 'mine' || tab.key === 'board' || tab.key === 'members' || tab.key === 'rooms' || tab.key === 'projects' || (hosted && tab.key === 'today'))
      ? path+'?project='+encodeURIComponent(scope) : path;
    const current = tab.key === active ? ' aria-current="page"' : '';
    return `<a${tab.lane === null || (hosted && tab.key==='today') ? '' : ` class="l-${tab.lane}"`} href="${escape(href)}"${current} aria-label="${count > 0 ? `${label}, ${count}` : label}">${icon(tab.icon)}${label}${badge}</a>`;
  }).join('');
  const issue = !hosted && page.viewer && canWrite(page.viewer);
  const plus = tasks !== undefined ? quickAdd(store, issue ? '<a href="/ui/new">New issue</a>' : '') : issue ? `<a class="ibtn plus" href="/ui/new" aria-label="New issue">${icon('plus')}</a>` : '';
  const brand = `<a class="brand" href="${hosted ? '/ui/board' : '/ui'}" aria-label="pd, ${hosted ? 'Organization' : 'Today'}"><b>pd</b><span>polylinedb</span></a>${store === 'local' ? '<em class="store">local</em>' : ''}`;
  const links = `<nav class="tabs" aria-label="Main">${nav}</nav>`;
  return `${sprite}
<a class="skip" href="#main">Skip to content</a>
${hosted ? '<div class="frame">' : ''}<header class="top${store === 'local' ? ' local' : ''}">
${hosted ? '<div class="home"><input type="checkbox" class="panel-toggle" id="panel-toggle" aria-label="Navigation'+(owner.length ? `, ${owner.length} waiting for you` : '')+'" aria-controls="side-panel"><label class="panel-label" for="panel-toggle" aria-hidden="true">'+icon('menu')+(owner.length ? `<b>${owner.length}</b>` : '')+'</label>'+brand+'</div>' : ''}
${hosted ? page.strip ?? page.viewer?.strip ?? '' : brand + links}
${plus}
</header>
${hosted?`<aside class="side-panel" id="side-panel" data-project="${escape(scope ?? '')}">${links}${scope&&!panel.includes('class="project-picker"')?`<p class="scope">${escape(scope)}</p>`:''}${scope?ownerList(owner,scope):''}${panel}</aside></div>`:''}`;
}

export function pageHeadMetadata(title: string, dark = false): string {
  return `<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="color-scheme" content="${dark ? "light dark" : "light"}">
<meta name="theme-color" content="${palette.light.bg}">
${dark ? `<meta name="theme-color" content="${palette.dark.bg}" media="(prefers-color-scheme: dark)">` : ''}
<meta name="robots" content="noindex">
<title>${escape(title)} · pd</title>
<link rel="icon" type="image/png" sizes="32x32" href="${faviconPngHref}">
<link rel="icon" type="image/svg+xml" sizes="any" href="${faviconHref}">`;
}

export function document(page: { title: string; body: string; viewer: Viewer; counts: TabCounts; tab?: Tab; footer?: string }): string {
  const footer = page.footer ?? `As of ${escape(fullTime(page.viewer.now, page.viewer.zone))}. Every time on this page is ${escape(zoneLabel(page.viewer.zone))}.`;
  return `<!doctype html>
<html lang="en">
<head>
${pageHeadMetadata(page.title, true)}
<script type="speculationrules">${speculationRules}</script>
<style>${styles}${(page.viewer.panel || page.viewer.strip)?rosterStyles:''}</style>
</head>
<body>
${pageHeader(page)}
<main id="main">
${page.body}
<p class="foot">${footer}</p>
</main>
<script>${pageScript}</script>
</body>
</html>`;
}
