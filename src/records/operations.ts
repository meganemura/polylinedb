// Selects the domain operation; each domain owns its validation, SQL, and conflicts.
import { executeOperation as executeIssue, parseOperation as parseIssue, operationSchemas as issueSchemas } from "./issues/issues.ts";
import type { Operation as IssueOperation, OperationResult as IssueResult } from "./issues/issues.ts";
import type { SqlExecutor } from "./store/sql.ts";
import { executeMemoryOperation, parseMemoryOperation, memorySchemas, parseMemoryRevision, observedMemoryProject, memoryFreshness } from "./memories/memories.ts";
import type { MemoryOperation, MemoryResult, MemoryStore, MemoryRevision, MemoryFreshness } from "./memories/memories.ts";
import { issueQueries } from "./store/issue-queries.ts";
import { PolylinedbError } from './store/errors.ts';
import { readyLabel } from '../transition/index.ts';
import type { Actor } from '../transition/index.ts';
import { operationAccess } from './operation-policy.ts';
import { asActor } from './claims/agent-gate.ts';
import { parseDependencyOperation, executeDependencyOperation, dependencySchemas } from './dependencies/dependencies.ts';
import type { DependencyOperation, DependencyResult } from './dependencies/dependencies.ts';
import { claimSchemas, parseClaimOperation, executeClaimOperation } from './claims/claims.ts';
import type { ClaimOperation, ClaimResult } from './claims/claims.ts';
import { changesSchemas, parseChangesOperation, parseWaitOperation, executeChangesOperation, executeWaitOperation } from './changes/changes.ts';
import type { ChangesOperation, ChangesResult, WaitOperation } from './changes/changes.ts';
import { executeLandOrderOperation, landOrderSchemas, landOrderWarnings, parseLandOrderOperation, readLandOrders } from './land-order/land-order.ts';
import type { LandOrder, LandOrderOperation, LandOrderResult, LandOrderWarning } from './land-order/land-order.ts';
import { executeResourceOperation, parseResourceOperation, resourceSchemas } from './resources/resources.ts';
import type { ResourceOperation, ResourceResult } from './resources/resources.ts';
import { executePostOperation, parsePostOperation, postSchemas } from './posts/posts.ts';
import type { PostOperation, PostResult } from './posts/posts.ts';
import { executeItemOperation, itemSchemas, parseItemOperation } from './items/items.ts';
import type { ItemOperation, ItemResult } from './items/items.ts';
import { readIssueItems } from './store/issue-items.ts';
import type { Item } from './store/issue-items.ts';
import { executeProjectOperation, parseProjectOperation, projectSchemas } from './projects/projects.ts';
import { idsMoved, namesIssues, presentError, presentKeys, readCurrentKeys, routeKeys, routeProject } from './projects/projects.ts';
import type { ProjectOperation, ProjectResult } from './projects/projects.ts';
import { executeRoleOperation, parseRoleOperation, roleSchemas } from './roles/roles.ts';
import type { RoleOperation, RoleResult } from './roles/roles.ts';
import { executeTeamOperation, parseTeamOperation, teamSchemas } from './team/team.ts';
import type { TeamOperation, TeamResult } from './team/team.ts';
import { executeMyTaskOperation, guardMyTasks, myTaskSchemas, parseMyTaskOperation } from './my-tasks/my-tasks.ts';
import type { MyTaskOperation, MyTaskResult } from './my-tasks/my-tasks.ts';
export type Operation = MyTaskOperation | (Exclude<IssueOperation, { op: 'actor' }> & { observed_memory_revision?: MemoryRevision }) | Extract<IssueOperation, { op: 'actor' }> | MemoryOperation | DependencyOperation | ClaimOperation | ChangesOperation | WaitOperation | LandOrderOperation | ResourceOperation | PostOperation | ItemOperation | ProjectOperation | RoleOperation | TeamOperation;
/** show and list add land_order only on request; list aligns it with issues. show always adds the issue's items. */
export type OperationResult = MyTaskResult | (IssueResult & { memory_freshness?: MemoryFreshness; land_order?: LandOrder | LandOrder[]; items?: Item[] }) | MemoryResult | DependencyResult | ClaimResult | (Extract<ClaimResult, { handoff: unknown }> & { land_order_warnings?: LandOrderWarning[] }) | ChangesResult | LandOrderResult | ResourceResult | PostResult | ItemResult | ProjectResult | RoleResult | TeamResult;
const observedSchema = { type: 'string', maxLength: 4100, description: 'Opaque token from memory_context with with_revision. The advisory covers that project, including on unfiltered list/search.' };
export const operationSchemas = { ...issueSchemas, ...memorySchemas, ...dependencySchemas, ...claimSchemas, ...changesSchemas, ...landOrderSchemas, ...resourceSchemas, ...postSchemas, ...itemSchemas, ...projectSchemas, ...roleSchemas, ...teamSchemas, ...myTaskSchemas,
  ...Object.fromEntries(Object.entries(issueSchemas).filter(([key]) => key !== 'actor').map(([key, value]) => [key, { ...value, properties: { ...value.properties, observed_memory_revision: observedSchema } }])) };
export function parseOperation(value: unknown): Operation {
  if (value && typeof value === 'object' && 'op' in value && (value.op === 'changes' || value.op === 'wait')) return value.op === 'wait' ? parseWaitOperation(value) : parseChangesOperation(value);
  if (value && typeof value === 'object' && 'op' in value && typeof value.op === 'string' && value.op.startsWith('claim_')) return parseClaimOperation(value);
  if (value && typeof value === 'object' && 'op' in value && typeof value.op === 'string' && value.op.startsWith('dependency_')) return parseDependencyOperation(value);
  if (value && typeof value === 'object' && 'op' in value && typeof value.op === 'string' && value.op.startsWith('land_order_')) return parseLandOrderOperation(value);
  if (value && typeof value === 'object' && 'op' in value && typeof value.op === 'string' && value.op.startsWith('resource_')) return parseResourceOperation(value);
  if (value && typeof value === 'object' && 'op' in value && typeof value.op === 'string' && value.op.startsWith('memory_')) return parseMemoryOperation(value);
  if (value && typeof value === 'object' && 'op' in value && (value.op === 'projects' || value.op === 'project_rename')) return parseProjectOperation(value);
  if (value && typeof value === 'object' && 'op' in value && typeof value.op === 'string' && value.op.startsWith('role_')) return parseRoleOperation(value);
  if (value && typeof value === 'object' && 'op' in value && typeof value.op === 'string' && value.op.startsWith('team_')) return parseTeamOperation(value);
  if (value && typeof value === 'object' && 'op' in value && (value.op === 'item_add' || value.op === 'item_resolve')) return parseItemOperation(value);
  if (value && typeof value === 'object' && 'op' in value && (value.op === 'star' || value.op === 'unstar' || value.op === 'post' || value.op === 'posts')) return parsePostOperation(value);
  if (value && typeof value === 'object' && 'op' in value && (value.op === 'my_task_add' || value.op === 'my_task_list')) return parseMyTaskOperation(value);
  if (value && typeof value === 'object' && !Array.isArray(value) && 'observed_memory_revision' in value) {
    if (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) return parseIssue(value);
    const { observed_memory_revision, ...input } = value;
    const operation = parseIssue(input);
    if (operation.op === 'actor') return parseIssue(value);
    return { ...operation, observed_memory_revision: parseMemoryRevision(observed_memory_revision) };
  }
  return parseIssue(value);
}
// The domains see issue ids and current project names. A caller sees current keys, and a note for each name that moved.
// A key that is not an id makes the domains refuse, so only then are the keys read and the operation run again, and the
// current keys are read beside the operation: a caller that names ids pays no read before or after it.
export type FullResult = Exclude<OperationResult, import('./store/issue-record.ts').BriefPage | import('./store/issue-record.ts').IssueCounts>;
export function executeOperation(db: SqlExecutor, operation: Operation & { op: 'list' | 'search' | 'dependency_worklist'; view?: never; count_only?: false }, caller: string | Actor, store?: MemoryStore): Promise<FullResult>;
export function executeOperation(db: SqlExecutor, operation: Operation, caller: string | Actor, store?: MemoryStore): Promise<OperationResult>;
export function executeOperation(db: SqlExecutor, operation: Operation, caller: string | Actor, store?: MemoryStore): Promise<OperationResult> {
  return execute(db, operation, caller, store, false);
}
/** An operation that a person sent from a page. Only these change the owner's own tasks; every other client may add and list them. */
export function executeScreenOperation(db: SqlExecutor, operation: Operation, caller: string | Actor): Promise<OperationResult> {
  return execute(db, operation, caller, undefined, asActor(caller).kind === 'human');
}
async function execute(db: SqlExecutor, operation: Operation, caller: string | Actor, store: MemoryStore | undefined, screen: boolean): Promise<OperationResult> {
  const { operation: placed, notes, beforeProjectMoves } = await routeProject(db, operation);
  if (beforeProjectMoves) db = {reads:db.reads, batch:db.batch.bind(db), beforeProjectMoves};
  // A failed read beside the operation reads the keys of the result after it instead, so it never fails a write that committed.
  // A child of a renamed parent gets its key in the write itself, which a read beside the write cannot see.
  const childKey = placed.op === 'create' && 'parent' in placed && placed.parent !== undefined;
  const keysRead: Promise<ReadonlyMap<string, string> | undefined> = !namesIssues(placed) ? Promise.resolve(new Map()) : childKey ? Promise.resolve(undefined) : readCurrentKeys(db).catch(() => undefined);
  let routed = placed;
  let output: OperationResult;
  try { output = await executeRouted(db, placed, caller, store, screen); }
  catch (error) {
    const retry = await routeKeys(db, placed).catch(() => undefined);
    if (retry === undefined) { await keysRead; throw await presentError(db, error); }
    routed = retry.operation;
    if (retry.moved.length) notes.key_moved = retry.moved;
    try { output = await executeRouted(db, routed, caller, store, screen); }
    catch (second) { await keysRead; throw await presentError(db, second); }
  }
  const keys = await keysRead;
  if (keys && routed === placed) { const moved = idsMoved(placed, keys); if (moved.length) notes.key_moved = moved; }
  return { ...await presentKeys(db, output, keys), ...notes };
}
async function executeRouted(db: SqlExecutor, operation: Operation, caller: string | Actor, store: MemoryStore | undefined, screen: boolean): Promise<OperationResult> {
  const actor = asActor(caller);
  if (operationAccess(operation.op) === 'write') await guardMyTasks(db, operation, screen);
  if (actor.kind === 'agent' && operation.op === 'dependency_worklist' && operation.state === 'ready') {
    if (operation.label !== undefined && operation.label !== readyLabel) throw new PolylinedbError('invalid_input', `An agent reads the ready worklist through the ${readyLabel} label`, 400);
    return dispatch(db, { ...operation, label: readyLabel }, actor, store);
  }
  return dispatch(db, operation, actor, store);
}

async function dispatch(db: SqlExecutor, operation: Operation, actor: Actor, store?: MemoryStore): Promise<OperationResult> {
  switch (operation.op) {
    case 'claim_show': case 'claim_list': case 'claim_acquire': case 'claim_renew': case 'claim_report': case 'claim_release':
      return executeClaimOperation(db, operation, actor);
    case 'claim_handoff': {
      // The warning is advisory: it reads after the handoff committed, and nothing about the push is undone.
      const output = await executeClaimOperation(db, operation, actor);
      if (!('handoff' in output)) return output;
      return { ...output, land_order_warnings: await landOrderWarnings(db, output.handoff.issue.id) };
    }
    case 'changes':
      return executeChangesOperation(db, operation);
    case 'wait':
      return executeWaitOperation(db, operation);
    case 'dependency_add': case 'dependency_remove': case 'dependency_list': case 'dependency_worklist': case 'dependency_owner_waits':
      return executeDependencyOperation(db, operation, actor);
    case 'land_order_add': case 'land_order_remove': case 'land_order_list':
      return executeLandOrderOperation(db, operation, actor);
    case 'resource_add': case 'resource_update': case 'resource_list': case 'resource_live':
      return executeResourceOperation(db, operation, actor);
    case 'star': case 'unstar': case 'post': case 'posts':
      return executePostOperation(db, operation, actor);
    case 'item_add': case 'item_resolve':
      return executeItemOperation(db, operation, actor);
    case 'my_task_add': case 'my_task_list':
      return executeMyTaskOperation(db, operation, actor, store?.kind === 'cloud' ? new URL(store.url).hostname.split('.')[0] ?? 'cloud' : 'local');
    case 'projects': case 'project_rename':
      return executeProjectOperation(db, operation, actor);
    case 'role_put': case 'role_show': case 'role_list': case 'role_hold': case 'role_report': case 'role_leave':
      return executeRoleOperation(db, operation, actor);
    case 'team_context': case 'team_start': case 'team_update': case 'team_ask': case 'team_handoff': case 'team_done':
      return executeTeamOperation(db, operation, actor);
    case 'memory_create': case 'memory_show': case 'memory_list': case 'memory_search': case 'memory_update': case 'memory_delete': case 'memory_context':
      return executeMemoryOperation(db, operation, actor.id, store);
    default: {
      if (operation.op === 'actor') return executeIssue(db, operation, actor);
      const { observed_memory_revision, ...issueOperation } = operation;
      const output = await withItems(await withLandOrder(db, issueOperation, await executeIssue(db, issueOperation, actor)), db);
      if (observed_memory_revision === undefined) return output;
      let project = observedMemoryProject(observed_memory_revision);
      try {
        if ('issue' in output) project = output.issue.project;
        else if (operation.op === 'comment' || operation.op === 'comment_edit') {
          const rows = await db.reads.all(issueQueries.issueProject, { id: operation.id });
          const row = rows[0];
          if (rows.length !== 1 || !row || typeof row.project !== 'string') throw new Error('Issue project is unavailable');
          project = row.project;
        } else if (operation.op === 'list' || operation.op === 'search') project = operation.project ?? project;
        if (!store) throw new Error('Selected store identity is unavailable');
        return { ...output, memory_freshness: await memoryFreshness(db, observed_memory_revision, project, store) };
      } catch { return { ...output, memory_freshness: { status: 'unavailable', project } }; }
    }
  }
}

async function withLandOrder(db: SqlExecutor, operation: IssueOperation, output: IssueResult): Promise<IssueResult & { land_order?: LandOrder | LandOrder[] }> {
  if ((operation.op !== 'show' && operation.op !== 'list') || operation.with_land_order !== true) return output;
  if ('issue' in output) {
    const order = (await readLandOrders(db, [output.issue.id])).get(output.issue.id);
    if (!order) throw new PolylinedbError('not_found', 'Issue was not found', 404, { id: output.issue.id });
    return { ...output, land_order: order };
  }
  if (!('issues' in output)) return output;
  const orders = await readLandOrders(db, output.issues.map(issue => issue.id));
  return { ...output, land_order: output.issues.map(issue => orders.get(issue.id) ?? { issue_id: issue.id, revision: 1, after: [], before: [] }) };
}

// show carries every ask and check of the issue, so one read tells a lane what holds the issue.
async function withItems<T extends IssueResult>(output: T, db: SqlExecutor): Promise<T & { items?: Item[] }> {
  if (!('comments' in output)) return output;
  return { ...output, items: (await readIssueItems(db, [output.issue.id])).get(output.issue.id) ?? [] };
}
