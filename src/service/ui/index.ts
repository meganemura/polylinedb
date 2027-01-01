import { sidePanel } from './side-panel.ts';
import { outcomePage } from "./outcomes.ts";
import { projectDirectory } from './project-picker.ts';
import { roomProject } from '../../records/index.ts';
import { defaultZone, zoneSetting } from './zone.ts';
import { escape, title } from './html.ts';
import { agentList, roster } from './roster.ts';
import { floorPage } from './floor.ts';
/**
 * The /ui entry: maps a route to its reads, renders the page, and adds the page headers (ETag, CSP by hash). GET never writes.
 * POST routes go to writes.ts. Access, origin checks, and Server-Timing belong to the Worker entry.
 */
import { countMyTasks, storeName, myTaskLabel, departmentIssueIds, floorNow, issueDepartment, followProject, executeOperation, parseOperation, PolylinedbError, postHandles, postProjects, projectClosedIssues, projectIssues, projectTools, recentProjects, projectSummaries, type Actor, type Issue, type Status } from '../../records/index.ts';
import type { SqlExecutor } from '../../records/persistence/persistence.ts';
import { pageScript, speculationRules } from './assets.ts';
import { flash } from './brief.ts';
import { decisionsPage, messagePage, activityPage, agentsPage, issuePage, landingPage, membersPage, newPage, postsPage, projectPage, projectsPage, rolePage, searchPage, stuckPage, tabCounts, teamPage, todayPage,
  type IssueImage, type ActivityCursor, type PostsView } from './pages.ts';
import { readActivity, readIssueView, readRole, readTeam, searchHits } from './reads.ts';
import { giveTaskPage, mayChange, myTasksPage } from './my-tasks.ts';
import { composeLanes, readBadgeLanes, readHostedLanes, readLanes } from './today.ts';
import { doneParam, landedSentence, uiWrite, type WriteRoute } from './writes.ts';
import type { DispatchControl, DispatchOutcome, Viewer, ViewerRole } from './html.ts';
import { formLimitBytes, readForm } from './form.ts';
import type { PostsQuery, UiRoute, UiTarget } from './routes.ts';

export { bodyAfterTitle, title } from './html.ts';
export { pageScript, speculationRules } from './assets.ts';
export { issueActions, returnPath, type IssueAction, type WriteRoute } from './writes.ts';
export type { ActivityCursor } from './pages.ts';
export type { BoardLauncher } from './launch.ts';
export type { DispatchControl, DispatchOutcome, ViewerRole } from './html.ts';
export { uiTarget, type PostsQuery, type UiRoute, type UiTarget } from './routes.ts';

/** Who reads the page: the caller from Access, its role, and what Dispatch would do for it. */
export type UiCaller = { roomsAvailable?: boolean; boardAvailable?: boolean; actor: Actor; role: ViewerRole; dispatch: DispatchControl };

const projectSummaryLimit = 201;
const shownProjects = 200;
const projectIssueLimit = 101;
const shownProjectIssues = 100;
const closedLimit = 50;
const postsLimit = 50;
const shownHandles = 100;

// The page clock stops at the minute: every time it shows is minute-resolution, and a seconds clock would change the
// ETag on every request, so a revalidation within the same minute could never answer 304.
const viewerOf = (caller: UiCaller, labels: ReadonlyMap<string, string>): Viewer => ({ ...caller, labels, now: Math.floor(Date.now() / 60_000) * 60 });

async function sha256(text: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
  return btoa(String.fromCharCode(...digest));
}
// Workers forbid async work at module scope, so the first request computes the policy. Only the finished text is kept:
// a promise belongs to the request that made it and never settles for the others once that one has ended.
let policy: string | undefined;
/** The page policy: the speculation rules and the one fixed script, each allowed by its hash. No inline style attribute is written, but style-src stays 'unsafe-inline' for the one <style> block. */
export async function contentSecurityPolicy(): Promise<string> {
  if (policy !== undefined) return policy;
  const [rules, script] = await Promise.all([sha256(speculationRules), sha256(pageScript)]);
  policy = `default-src 'none'; script-src 'sha256-${rules}' 'sha256-${script}'; connect-src 'self'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`;
  return policy;
}
function allowImagePreviews(headers: Record<string,string>, html:string) {
  if (html.includes('<img loading="lazy"')) {
    headers['content-security-policy'] = headers['content-security-policy'].replace('img-src data:', "img-src data: 'self'");
  }
}

async function htmlHeaders(): Promise<Record<string, string>> {
  return {
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'private, no-cache',
    'x-content-type-options': 'nosniff',
    // Under no-referrer, browsers send Origin: null on a same-origin form POST, and the write routes reject that origin.
    'referrer-policy': 'same-origin',
    'content-security-policy': await contentSecurityPolicy(),
  };
}

export async function uiNotFoundResponse(caller: UiCaller, labels: ReadonlyMap<string, string>): Promise<Response> {
  const viewer = viewerOf(caller, labels);
  return new Response(messagePage('Not found', viewer.boardAvailable ? 'This page does not exist. <a href="/ui">Go to Organization</a>.' : 'This page does not exist. <a href="/ui">Go to Today</a>.', viewer, { today: 0, stuck: 0 }), { status: 404, headers: await htmlHeaders() });
}

async function doneIssue(db: SqlExecutor, id: string, actor: Actor): Promise<Issue | null> {
  try {
    const shown = await executeOperation(db, { op: 'show', id }, actor);
    return 'comments' in shown ? shown.issue : null;
  } catch (error) {
    if (error instanceof PolylinedbError && error.code === 'not_found') return null;
    throw error;
  }
}

const lanePages: ReadonlySet<UiRoute['page']> = new Set(['today', 'agents', 'stuck', 'landing']);

/** Every page with tab badges reads their lanes in the same parallel wave as its own reads. */
async function pageHtml(db: SqlExecutor, route: UiRoute, caller: Viewer, url: URL, issueImages?: UiHost['issueImages']): Promise<string | null> {
  // A page with a side panel counts the owner's tasks beside its own reads. One without, as on a local store, counts them here.
  const store = storeName(url.hostname);
  const baseViewer = { ...caller, store, ...(caller.boardAvailable || !mayChange(caller) ? {} : { tasks: await countMyTasks(db) }) };
  const actor = baseViewer.actor;
  // Per-request data only. A single project always wins over a query hint.
  const selected = url.searchParams.get('project') ?? undefined;
  const scope = 'project' in route ? route.project ?? undefined
    : route.page === 'new' ? selected?.split('\n').at(-1) : selected;
  const settingRead = baseViewer.boardAvailable && route.page !== 'issue' && scope ? zoneSetting(db,scope) : undefined;
  const viewerRead = settingRead ? settingRead.then(({zone}) => ({...baseViewer,zone})) : Promise.resolve(baseViewer);
  const done = doneParam(url.searchParams.get('done'));
  // A lane page and a done flash, which names the next item in any lane, read every lane; any other page reads only what its badges count.
  const lanesRead = () => lanePages.has(route.page) || done !== null ? readLanes(db, actor)
    : baseViewer.boardAvailable ? readHostedLanes(db, route.page === 'projects') : readBadgeLanes(db);
  const doneRead = done === null ? Promise.resolve(null) : doneIssue(db, done.id, actor);
  async function withDirectory(tab:'projects'|'today'|'members',named=selected,setting=named===scope?settingRead:undefined):Promise<[Viewer,Awaited<ReturnType<typeof projectDirectory>>?,Awaited<ReturnType<typeof sidePanel>>['board']?]> {
    if (!baseViewer.boardAvailable) return [await viewerRead];
    // Issue-only stores may not have installed the optional rooms tables.
    // A page that fails before it awaits the viewer must not leave this read unhandled.
    viewerRead.catch(()=>{});
    const [schema] = await db.batch([{sql:"SELECT 1 FROM sqlite_schema WHERE type='table' AND name='board_settings'",params:[]}]);
    if (!schema.rows.length) return [await viewerRead];
    // A project in the address needs no directory to find its room, so the two reads share a round.
    const [directory,namedRoom] = await Promise.all([projectDirectory(db),named ? roomProject(db,named) : null]);
    const name = named ?? directory.find(p=>p.team)?.name ?? directory[0]?.name;
    const room = namedRoom ?? (name ? await roomProject(db,name) : null);
    const viewer = await viewerRead;
    if (!room || !directory.some(p=>p.name===room.current)) return [viewer,directory];
    const {board,...side} = await sidePanel(db,{projects:directory,project:room,tab,manage:!!viewer.roomsAvailable,url,setting:named ? await setting : undefined});
    const strip = viewer.roomsAvailable ? roster(board,room.current) : undefined;
    return [{...viewer,...side,panelProject:room.current,strip},directory,board];
  }
  // A page about the whole store still shows the menu and the agents of one project: the one in its address, else the first.
  const framedRead = async (): Promise<Viewer> => (await withDirectory('projects',scope))[0];
  switch (route.page) {
    case 'mine': {
      // A hosted page already knows who waits in its project. A local store has issues alone.
      const [viewer, reads] = await Promise.all([framedRead(), baseViewer.boardAvailable ? null : readLanes(db, actor)]);
      const waiting = reads === null ? viewer.owner ?? [] : composeLanes(reads).you.map(({ issue }) => ({ href: `/ui/i/${encodeURIComponent(issue.id)}`, text: title(issue.body), source: issue.project }));
      return myTasksPage(db, viewer, url, null, mayChange(viewer) ? waiting : []);
    }
    case 'mine-give': return giveTaskPage(db, await framedRead(), route.id);
    case 'today': {
      const [viewer,directory,board] = await withDirectory('today');
      if(done===null && !url.searchParams.has('tasks') && viewer.panelProject && directory?.some(p=>p.team && p.name===viewer.panelProject)){
        const room=await roomProject(db,viewer.panelProject);
        return outcomePage(db,viewer,room.key,room.current,url.searchParams.get('days')==='7',viewer.roomsAvailable ? board : undefined);
      }
      if(done===null && selected && viewer.panelProject && url.searchParams.get('tasks')==='1'){
        return decisionsPage(viewer,viewer.panelProject);
      }
      const [reads,issue]=await Promise.all([lanesRead(),doneRead]);
      return todayPage(composeLanes(reads), viewer, done === null ? null : { ...done, issue });
    }
    case 'members': {
      const [viewer,,board] = await withDirectory('members');
      // The same people see it who see the faces in the header.
      if (!board || !viewer.roomsAvailable || !viewer.panelProject) return messagePage('Agents','This list is for an owner who may write, on a project with an organization.',viewer,{today:0,stuck:0});
      return membersPage(agentList(board,viewer.panelProject,viewer.zone ?? defaultZone),board.agents.length,viewer);
    }
    case 'agents': {
      const [viewer, reads] = await Promise.all([framedRead(), lanesRead()]);
      return agentsPage(composeLanes(reads), viewer);
    }
    case 'stuck': {
      const [viewer, reads] = await Promise.all([framedRead(), lanesRead()]);
      return stuckPage(composeLanes(reads), viewer);
    }
    case 'landing': {
      const [viewer, reads] = await Promise.all([framedRead(), lanesRead()]);
      return landingPage(composeLanes(reads), viewer, landedSentence(url.searchParams));
    }
    case 'activity': {
      const [viewer, reads, page] = await Promise.all([framedRead(), lanesRead(), readActivity(db, route.after)]);
      return activityPage(page, route.after === undefined || route.after === 'invalid' ? null : route.after, viewer, tabCounts(composeLanes(reads)));
    }
    case 'projects': {
      const [viewer,directory] = await withDirectory('projects');
      if (directory) {
        const [groups,reads] = await Promise.all([recentProjects(db,-1),lanesRead()]);
        return projectsPage(groups,false,reads.attention,viewer,tabCounts(composeLanes(reads)),directory.slice().sort((a,b)=>String(b.updated ?? "").localeCompare(String(a.updated ?? ""))).map(p=>p.name));
      }
      const [reads, projects] = await Promise.all([lanesRead(), recentProjects(db, projectSummaryLimit)]);
      return projectsPage(projects.slice(0, shownProjects), projects.length > shownProjects, reads.attention, viewer, tabCounts(composeLanes(reads)));
    }
    case 'project': {
      const {department} = route.filters;
      // The floor is the first look. Any filter but a department, and the list the reader asks for, keep the rows.
      const asked = Object.keys(route.filters), list = url.searchParams.get('view') === 'list';
      const frame = withDirectory('projects', route.project), numberedRead = departmentIssueIds(db,'','').then(ids => ids !== null, () => false);
      if (baseViewer.roomsAvailable && route.tool === null && !list && asked.every(name => name === 'department')) {
        frame.catch(() => {});
        const [known,tables] = await Promise.all([roomProject(db,route.project).catch(() => null),numberedRead]);
        if (known && tables) {
          const [[viewer,,board],reads,floor] = await Promise.all([frame,lanesRead(),floorNow(db,known.key,known.current)]);
          if (board?.roles.length && floor) return floorPage({...floor,board,project:known.current,department},viewer,tabCounts(composeLanes(reads)));
        }
      }
      const chosen = async (project: string) => {
        if (department === undefined) return undefined;
        // A department that is gone, or a store without departments, has no issue to show.
        return await departmentIssueIds(db,(await roomProject(db,project)).key,department).catch(() => null) ?? [];
      };
      const read = (project: string) => Promise.all([
        chosen(project).then(ids => projectIssues(db, route.tool, project, projectIssueLimit, route.filters, ids)),
        projectClosedIssues(db, route.tool, project, closedLimit), projectTools(db, project)]);
      // A rename moves all tools and keeps old names one hop from the current name.
      // Only look up a move for an empty project, not an empty filtered result.
      // The list of departments narrows nothing until the store holds the department of an issue, and no name answers null then.
      const [[viewer,,board], reads, original, numbered] = await Promise.all([frame, lanesRead(), read(route.project), numberedRead]);
      const moved = original[2].length === 0 ? await followProject(db, route.project) : undefined;
      const [issues, closed, tools] = moved === undefined ? original : await read(moved);
      return projectPage({ floor: numbered && !!board?.roles.length && !!viewer.roomsAvailable, tools, tool: route.tool, project: moved ?? route.project, filters: route.filters, departments: numbered ? board?.roles.map(row => String(row.role)) ?? [] : [],
        issues: issues.slice(0, shownProjectIssues), more: issues.length > shownProjectIssues, closed }, viewer, tabCounts(composeLanes(reads)));
    }
    case 'search': {
      const [viewer, reads, found] = await Promise.all([framedRead(), lanesRead(), searchHits(db, route.query, actor)]);
      return searchPage(route.query, found.hits, found.more, found.rejected, viewer, tabCounts(composeLanes(reads)));
    }
    case 'new': {
      const [viewer, reads, projects] = await Promise.all([framedRead(), lanesRead(), projectSummaries(db, shownProjects)]);
      const counts = tabCounts(composeLanes(reads));
      if (viewer.role === 'reader') return messagePage('New issue', 'Signed in as a reader. New issues wait on the owner.', viewer, counts);
      // The project page links here with ?project=<tool>\n<project>, the value of the project select.
      return newPage(projects, url.searchParams.get('project'), viewer, counts);
    }
    case 'posts': {
      const [viewer, reads, posts] = await Promise.all([framedRead(), lanesRead(), readPosts(db, route, actor)]);
      return postsPage(posts.view, posts.projectOf, viewer, tabCounts(composeLanes(reads)), postsBack(route));
    }
    case 'team': {
      const [viewer, reads, view] = await Promise.all([framedRead(), lanesRead(), readTeam(db, route.project, actor)]);
      return teamPage(view, viewer, tabCounts(composeLanes(reads)));
    }
    case 'role': {
      const [viewer, reads, view] = await Promise.all([framedRead(), lanesRead(), readRole(db, route.project, route.slug, actor)]);
      return view === null ? null : rolePage(view, viewer, tabCounts(composeLanes(reads)));
    }
    case 'issue': {
      // The menu and the agents are those of the issue's project, as on the list that led here.
      const framed = async (): Promise<Viewer> => {
        if (!baseViewer.boardAvailable) return baseViewer;
        const [found] = await db.batch([{ sql: 'SELECT project FROM issues WHERE id=coalesce((SELECT issue_id FROM issue_keys WHERE key=?),?)', params: [route.id,route.id] }]);
        if (!found.rows[0]) return baseViewer;
        const project = String(found.rows[0].project);
        const setting = zoneSetting(db, project);
        const [[viewer], {zone}] = await Promise.all([withDirectory('projects', project, setting), setting]);
        return {...viewer,zone};
      };
      const [viewer, reads, view, issue, images, department] = await Promise.all([framed(), lanesRead(), readIssueView(db, route.id, actor), doneRead, issueImages?.(route.id),
        baseViewer.boardAvailable ? issueDepartment(db, route.id) : null]);
      if (view === null) return null;
      // An own task has one page, so a link to its id opens it there.
      if (view.issue.labels.includes(myTaskLabel)) return myTasksPage(db, (await withDirectory('projects', selected))[0], url, view.issue.id);
      const lanes = composeLanes(reads);
      const top = done !== null && done.id === route.id ? flash(done.kind, issue, done.id, lanes, viewer) : '';
      return issuePage(view, viewer, tabCounts(lanes), top, '', images, department);
    }
    default: { const unreachable: never = route; return unreachable; }
  }
}

/** A project is chosen by name alone, as the posts read takes it; with none chosen, every project. The persona list holds the handles that have posted. */
async function readPosts(db: SqlExecutor, query: PostsQuery, actor: Actor): Promise<{ view: PostsView; projectOf: Map<string, string> }> {
  const [summaries, known] = await Promise.all([projectSummaries(db, shownProjects), postHandles(db, shownHandles)]);
  const projects = [...new Set(summaries.map(summary => summary.project))];
  const handles = known.map(entry => entry.handle);
  const minStars = /^(0|[1-9][0-9]{0,8})$/.test(query.minStars) ? Number(query.minStars) : null;
  const base = { project: query.project, projects: query.project === null || projects.includes(query.project) ? projects : [query.project, ...projects],
    handle: query.handle, handles: query.handle === '' || handles.includes(query.handle) ? handles : [query.handle, ...handles], minStars: minStars ?? 0 };
  if (minStars === null) return { view: { ...base, page: { problem: 'The star filter must be a whole number.' } }, projectOf: new Map() };
  try {
    const page = await executeOperation(db, parseOperation({ op: 'posts', min_stars: minStars, limit: postsLimit, ...(query.project === null ? {} : { project: query.project }),
      ...(query.handle === '' ? {} : { handle: query.handle }), ...(query.after === null ? {} : { after: query.after }) }), actor);
    if (!('posts' in page)) throw new PolylinedbError('storage_error', 'Posts are unavailable', 500);
    const projectOf = query.project === null ? await postProjects(db, page.posts.map(post => post.issue_id)) : new Map<string, string>();
    return { view: { ...base, page }, projectOf };
  } catch (error) {
    if (error instanceof PolylinedbError && error.status === 400) return { view: { ...base, page: { problem: `${error.message}.`.replace('..', '.') } }, projectOf: new Map() };
    throw error;
  }
}
/** Where a star form returns: this page with the same filters, so the person lands back on the post they starred. */
function postsBack(query: PostsQuery): string {
  const params = new URLSearchParams();
  if (query.project !== null) params.set('project', query.project);
  if (query.handle !== '') params.set('handle', query.handle);
  if (query.minStars !== '' && query.minStars !== '0') params.set('min_stars', query.minStars);
  if (query.after !== null) params.set('after', query.after);
  const text = params.toString();
  return text === '' ? '/ui/posts' : `/ui/posts?${text}`;
}

async function entityTag(html: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(html)));
  return `"${[...digest.slice(0, 16)].map(byte => byte.toString(16).padStart(2, '0')).join('')}"`;
}

// If-None-Match uses the weak comparison, and a compressing proxy may weaken a strong tag on the way to the browser.
function revalidates(ifNoneMatch: string | null, etag: string): boolean {
  if (ifNoneMatch === null) return false;
  if (ifNoneMatch.trim() === '*') return true;
  return ifNoneMatch.split(',').some(tag => tag.trim().replace(/^W\//, '') === etag);
}

export async function uiResponse(db: SqlExecutor, labels: ReadonlyMap<string, string>, route: UiRoute, caller: UiCaller, url: URL, ifNoneMatch: string | null, issueImages?: UiHost['issueImages']): Promise<Response> {
  const viewer = viewerOf(caller, labels);
  const [html, headers] = await Promise.all([pageHtml(db, route, viewer, url, issueImages), htmlHeaders()]);
  if (html === null) return uiNotFoundResponse(caller, labels);
  allowImagePreviews(headers, html);
  const etag = await entityTag(html);
  const { 'content-type': _, ...revalidation } = headers;
  if (revalidates(ifNoneMatch, etag)) return new Response(null, { status: 304, headers: { ...revalidation, etag } });
  return new Response(html, { headers: { ...headers, etag } });
}

/** Runs one /ui POST and turns its answer into a response: 303 to a /ui path, JSON for the fixed script, or a page. */
export async function uiWriteResponse(db: SqlExecutor, labels: ReadonlyMap<string, string>, route: WriteRoute, caller: UiCaller, form: URLSearchParams | 'invalid', json: boolean,
  dispatch: (id: string, form: URLSearchParams | 'invalid') => Promise<DispatchOutcome>, issueImages?: UiHost['issueImages']): Promise<Response> {
  const answer = await uiWrite(route, form, json, { db, viewer: viewerOf(caller, labels), dispatch, issueImages });
  if (answer.location !== undefined) return new Response(null, { status: answer.status, headers: { location: answer.location, 'cache-control': 'no-store' } });
  if (answer.json !== undefined) return new Response(JSON.stringify(answer.json), { status: answer.status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
  const headers = await htmlHeaders();
  allowImagePreviews(headers,answer.html ?? '');
  return new Response(answer.html ?? '', { status: answer.status, headers: { ...headers, 'cache-control': 'no-store' } });
}

/** What a host hands /ui for one request: the store, the actor labels, who is asking, and how a Dispatch press is delivered. */
export type UiHost = { issueImages?: (issueId: string) => Promise<IssueImage[]>; db: SqlExecutor; labels: ReadonlyMap<string, string>; caller: UiCaller; dispatch: (id: string, form: URLSearchParams | 'invalid') => Promise<DispatchOutcome> };

/** A /ui write accepts only a missing Origin or the request's own origin, so another site's form cannot post here. */
export function uiWriteOriginAllowed(request: Request): boolean {
  const origin = request.headers.get('origin');
  return origin === null || origin === new URL(request.url).origin;
}

// Only an explicit application/json asks for JSON. A browser form post sends */* too, and it gets the redirect or the page.
function wantsJson(request: Request): boolean {
  return (request.headers.get('accept') ?? '').split(',').some(entry => entry.split(';')[0]?.trim().toLowerCase() === 'application/json');
}

const methodNotAllowed = (allow: 'GET' | 'POST') => new Response(JSON.stringify({ error: { code: 'method_not_allowed', message: `Use ${allow}.` } }),
  { status: 405, headers: { 'content-type': 'application/json', allow } });

/** Serves one /ui page or write for a caller the host already admitted. Moved views and unknown /ui paths stay with the host, which answers them before Access. */
export async function serveUi(request: Request, target: Extract<UiTarget, { kind: 'ui' | 'write' | 'not_found_page' }>, host: UiHost): Promise<Response> {
  if (target.kind === 'write') {
    if (request.method !== 'POST') return methodNotAllowed('POST');
    // Dispatch keeps its own smaller limit: its only field is a 4096-character note.
    const dispatch = target.route.kind === 'issue' && target.route.action === 'dispatch';
    const form = await readForm(request, dispatch ? 16 * 1024 : formLimitBytes);
    return uiWriteResponse(host.db, host.labels, target.route, host.caller, form, wantsJson(request), host.dispatch, host.issueImages);
  }
  if (request.method !== 'GET') return methodNotAllowed('GET');
  if (target.kind === 'not_found_page') return uiNotFoundResponse(host.caller, host.labels);
  return uiResponse(host.db, host.labels, target.route, host.caller, new URL(request.url), request.headers.get('if-none-match'), host.issueImages);
}
export { serveBoard } from './board.ts';
export { serveRooms } from './rooms.ts';
