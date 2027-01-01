/**
 * Turns a /ui address and method into the page or write it names. Every host that serves /ui (the Worker and the local
 * `pd ui` server) reads the same table, so a link means the same page on both. Access and storage stay with the host.
 */
import { parseRoleSlug, parseIssueId, type ProjectFilters, type Status } from '../../records/index.ts';
import type { ActivityCursor } from './pages.ts';
import { issueActions, type IssueAction, type WriteRoute } from './writes.ts';

export type UiRoute = { page: 'mine' } | { page: 'mine-give'; id: string } | { page: 'today' } | { page: 'agents' } | { page: 'members' } | { page: 'activity'; after?: ActivityCursor | 'invalid' } | { page: 'landing' } | { page: 'stuck' }
  | { page: 'projects' } | { page: 'project'; tool: string | null; project: string; filters: ProjectFilters } | { page: 'search'; query: string }
  | { page: 'new' } | { page: 'issue'; id: string } | ({ page: 'posts' } & PostsQuery)
  | { page: 'team'; project: string | null } | { page: 'role'; project: string; slug: string };
/** The posts filters as the address bar carries them; the read validates them, so a bad value becomes a sentence on the page. */
export type PostsQuery = { project: string | null; handle: string; minStars: string; after: string | null };

/** A page to read, a write to run, a moved view, a /ui address that names nothing, or a page whose query is invalid. */
export type UiTarget = { kind: 'ui'; route: UiRoute } | { kind: 'write'; route: WriteRoute } | { kind: 'redirect'; location: string } | { kind: 'missing' } | { kind: 'not_found_page' };

function scopeName(value: string): boolean {
  return value.trim().length > 0 && !value.includes('\u0000') && !/\p{Cc}/u.test(value) && new TextEncoder().encode(value).length <= 256;
}

const projectStatuses = ['open', 'in_progress', 'deferred', 'closed'] as const satisfies readonly Status[];

const works = ['claimed', 'waiting', 'free'] as const;

// A form sends every field, so an empty one means no filter.
function projectFilters(url: URL): ProjectFilters | 'invalid' {
  const given = (name: string) => url.searchParams.get(name)?.trim() || null;
  const status = given('status');
  const label = given('label');
  const priority = given('priority');
  const work = given('work');
  const agent = given('agent');
  const words = given('words');
  const department = given('department');
  const order = given('order');
  const filters: ProjectFilters = {};
  if (status !== null) {
    if (!projectStatuses.includes(status as Status)) return 'invalid';
    filters.status = status as Status;
  }
  if (label !== null) {
    if (!scopeName(label)) return 'invalid';
    filters.label = label;
  }
  if (priority !== null) {
    if (!/^[0-4]$/.test(priority)) return 'invalid';
    filters.priority = Number(priority);
  }
  if (work !== null) {
    const known = works.find(value => value === work);
    if (known === undefined) return 'invalid';
    filters.work = known;
  }
  if (agent !== null) {
    if (!scopeName(agent)) return 'invalid';
    filters.agent = agent;
  }
  if (words !== null) {
    if (!scopeName(words)) return 'invalid';
    filters.words = words;
  }
  if (department !== null) {
    if (!scopeName(department)) return 'invalid';
    filters.department = department;
  }
  if (order !== null) {
    if (order !== 'updated') return 'invalid';
    filters.newest = true;
  }
  return filters;
}

function projectRoute(pathname: string): UiRoute | null {
  const segments = pathname.slice('/ui/p/'.length).split('/');
  if (segments.length < 2) return null;
  const decoded: string[] = [];
  for (const segment of segments) {
    if (segment.length === 0) return null;
    let value: string;
    try { value = decodeURIComponent(segment); } catch { return null; }
    if (!scopeName(value)) return null;
    decoded.push(value);
  }
  const tool = decoded[0];
  if (tool === undefined) return null;
  return { page: 'project', tool, project: decoded.slice(1).join('/'), filters: {} };
}

// A role address is the project's segments and then the slug, as /ui/p/ spells a project. A slug never holds a slash,
// so the last segment is the role and the rest is the project, however many segments the project's name has.
function roleRoute(pathname: string): UiRoute | null {
  const segments = pathname.slice('/ui/role/'.length).split('/');
  if (segments.length < 2) return null;
  const decoded: string[] = [];
  for (const segment of segments) {
    if (segment.length === 0) return null;
    let value: string;
    try { value = decodeURIComponent(segment); } catch { return null; }
    if (!scopeName(value)) return null;
    decoded.push(value);
  }
  try { return { page: 'role', project: decoded.slice(0, -1).join('/'), slug: parseRoleSlug(decoded.at(-1)) }; }
  catch { return null; }
}

function issueTarget(pathname: string): UiTarget {
  const rest = pathname.slice('/ui/i/'.length);
  const slash = rest.indexOf('/');
  const idPart = slash === -1 ? rest : rest.slice(0, slash);
  const action = slash === -1 ? '' : rest.slice(slash + 1);
  if (idPart.length === 0 || (action !== '' && !issueActions.includes(action as IssueAction))) return { kind: 'missing' };
  let value: string;
  try { value = decodeURIComponent(idPart); } catch { return { kind: 'missing' }; }
  try {
    const id = parseIssueId(value);
    return action === '' ? { kind: 'ui', route: { page: 'issue', id } } : { kind: 'write', route: { kind: 'issue', id, action: action as IssueAction } };
  } catch { return { kind: 'missing' }; }
}

// The views of the earlier /ui keep working as links: each moved permanently to the page that now shows the same thing.
const movedViews: Readonly<Record<string, string>> = { '/ui/inbox': '/ui', '/ui/working': '/ui/agents', '/ui/blocked': '/ui/stuck', '/ui/recent': '/ui/activity' };
const pages: Readonly<Record<string, UiRoute>> = {
  '/ui/my': { page: 'mine' }, '/ui': { page: 'today' }, '/ui/': { page: 'today' }, '/ui/today': { page: 'today' }, '/ui/agents': { page: 'agents' }, '/ui/members': { page: 'members' }, '/ui/activity': { page: 'activity' }, '/ui/landing': { page: 'landing' }, '/ui/stuck': { page: 'stuck' },
  '/ui/projects': { page: 'projects' }, '/ui/search': { page: 'search', query: '' }, '/ui/new': { page: 'new' },
  '/ui/posts': { page: 'posts', project: null, handle: '', minStars: '0', after: null },
  '/ui/team': { page: 'team', project: null },
};

// An after link carries the feed cursor and its store incarnation. Without `after` the page shows the newest events.
function activityCursor(url: URL): { after?: ActivityCursor | 'invalid' } {
  const after = url.searchParams.get('after');
  if (after === null) return {};
  const incarnation = url.searchParams.get('incarnation');
  const since = /^(0|[1-9][0-9]{0,15})$/.test(after) ? Number(after) : NaN;
  if (!Number.isSafeInteger(since) || incarnation === null || !/^[a-f0-9]{32}$/.test(incarnation)) return { after: 'invalid' };
  return { after: { since, incarnation } };
}

/** The page's own query fills the route: project filters, the activity cursor, the search text, and the posts filters. */
function withQuery(route: UiRoute, url: URL): UiTarget {
  if (route.page === 'project') {
    const filters = projectFilters(url);
    return filters === 'invalid' ? { kind: 'not_found_page' } : { kind: 'ui', route: { ...route, filters } };
  }
  if (route.page === 'team') {
    const project = url.searchParams.get('project');
    if (project === null || project.trim() === '') return { kind: 'ui', route: { page: 'team', project: null } };
    return scopeName(project) ? { kind: 'ui', route: { page: 'team', project } } : { kind: 'not_found_page' };
  }
  if (route.page === 'activity') return { kind: 'ui', route: { page: 'activity', ...activityCursor(url) } };
  if (route.page === 'search') return { kind: 'ui', route: { page: 'search', query: url.searchParams.get('q') ?? '' } };
  if (route.page === 'posts') {
    const value = (name: string) => { const given = url.searchParams.get(name); return given === null || given.trim() === '' ? null : given.trim(); };
    return { kind: 'ui', route: { page: 'posts', project: value('project'), handle: value('handle') ?? '', minStars: value('min_stars') ?? '0', after: value('after') } };
  }
  return { kind: 'ui', route };
}

/** Names what a /ui address asks for, or null when the path is not under /ui. A page route arrives with its query already read. */
export function uiTarget(url: URL, method: string): UiTarget | null {
  const pathname = url.pathname;
  if (pathname !== '/ui' && !pathname.startsWith('/ui/')) return null;
  const moved = movedViews[pathname];
  if (moved !== undefined) return { kind: 'redirect', location: moved };
  if (pathname === '/ui/new' && method === 'POST') return { kind: 'write', route: { kind: 'new' } };
  if (pathname === '/ui/landing/landed') return { kind: 'write', route: { kind: 'landed' } };
  const own = /^\/ui\/my\/(?:add|([^/]+)\/(done|undo|edit|give))$/.exec(pathname);
  if (own?.[2] === 'give' && method !== 'POST') return { kind: 'ui', route: { page: 'mine-give', id: own[1]! } };
  if (own) return { kind: 'write', route: own[1] === undefined ? { kind: 'my', action: 'add' } : { kind: 'my', action: own[2] as 'done' | 'undo' | 'edit' | 'give', id: own[1] } };
  const page = Object.hasOwn(pages, pathname) ? pages[pathname] : undefined;
  if (page !== undefined) return withQuery(page, url);
  if (pathname.startsWith('/ui/projects/')) {
    let project: string;
    try { project = decodeURIComponent(pathname.slice('/ui/projects/'.length)); } catch { return { kind: 'missing' }; }
    return scopeName(project) ? withQuery({ page: 'project', tool: null, project, filters: {} }, url) : { kind: 'missing' };
  }
  if (pathname.startsWith('/ui/p/')) {
    const route = projectRoute(pathname);
    return route === null ? { kind: 'missing' } : withQuery(route, url);
  }
  if (pathname.startsWith('/ui/role/')) {
    const route = roleRoute(pathname);
    return route === null ? { kind: 'missing' } : { kind: 'ui', route };
  }
  if (pathname.startsWith('/ui/i/')) return issueTarget(pathname);
  return { kind: 'missing' };
}
