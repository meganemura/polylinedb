import type { Operation } from './operations.ts';

export type OperationAccess = 'read' | 'write';

type McpHints = {
  readOnlyHint: boolean;
  destructiveHint: boolean;
  idempotentHint: boolean;
};

type OperationPolicy = {
  access: OperationAccess;
  mcp: McpHints;
};

const operationPolicy = {
  actor: { access: 'read', mcp: { readOnlyHint: true, destructiveHint: false, idempotentHint: true } },
  create: { access: 'write', mcp: { readOnlyHint: false, destructiveHint: false, idempotentHint: true } },
  show: { access: 'read', mcp: { readOnlyHint: true, destructiveHint: false, idempotentHint: true } },
  list: { access: 'read', mcp: { readOnlyHint: true, destructiveHint: false, idempotentHint: true } },
  search: { access: 'read', mcp: { readOnlyHint: true, destructiveHint: false, idempotentHint: true } },
  comment: { access: 'write', mcp: { readOnlyHint: false, destructiveHint: false, idempotentHint: false } },
  comment_edit: { access: 'write', mcp: { readOnlyHint: false, destructiveHint: true, idempotentHint: true } },
  star: { access: 'write', mcp: { readOnlyHint: false, destructiveHint: false, idempotentHint: true } },
  unstar: { access: 'write', mcp: { readOnlyHint: false, destructiveHint: true, idempotentHint: true } },
  post: { access: 'write', mcp: { readOnlyHint: false, destructiveHint: false, idempotentHint: false } },
  posts: { access: 'read', mcp: { readOnlyHint: true, destructiveHint: false, idempotentHint: true } },
  update: { access: 'write', mcp: { readOnlyHint: false, destructiveHint: true, idempotentHint: true } },
  close: { access: 'write', mcp: { readOnlyHint: false, destructiveHint: true, idempotentHint: true } },
  reopen: { access: 'write', mcp: { readOnlyHint: false, destructiveHint: true, idempotentHint: true } },
  memory_create: { access: 'write', mcp: { readOnlyHint: false, destructiveHint: false, idempotentHint: true } },
  memory_show: { access: 'read', mcp: { readOnlyHint: true, destructiveHint: false, idempotentHint: true } },
  memory_list: { access: 'read', mcp: { readOnlyHint: true, destructiveHint: false, idempotentHint: true } },
  memory_search: { access: 'read', mcp: { readOnlyHint: true, destructiveHint: false, idempotentHint: true } },
  memory_update: { access: 'write', mcp: { readOnlyHint: false, destructiveHint: true, idempotentHint: true } },
  memory_delete: { access: 'write', mcp: { readOnlyHint: false, destructiveHint: true, idempotentHint: true } },
  memory_context: { access: 'read', mcp: { readOnlyHint: true, destructiveHint: false, idempotentHint: true } },
  dependency_add: { access: 'write', mcp: { readOnlyHint: false, destructiveHint: false, idempotentHint: true } },
  dependency_remove: { access: 'write', mcp: { readOnlyHint: false, destructiveHint: true, idempotentHint: true } },
  dependency_list: { access: 'read', mcp: { readOnlyHint: true, destructiveHint: false, idempotentHint: true } },
  dependency_owner_waits: { access: 'read', mcp: { readOnlyHint: true, destructiveHint: false, idempotentHint: true } },
  dependency_worklist: { access: 'read', mcp: { readOnlyHint: true, destructiveHint: false, idempotentHint: true } },
  claim_show: { access: 'read', mcp: { readOnlyHint: true, destructiveHint: false, idempotentHint: true } },
  claim_list: { access: 'read', mcp: { readOnlyHint: true, destructiveHint: false, idempotentHint: true } },
  claim_acquire: { access: 'write', mcp: { readOnlyHint: false, destructiveHint: false, idempotentHint: true } },
  claim_renew: { access: 'write', mcp: { readOnlyHint: false, destructiveHint: false, idempotentHint: true } },
  claim_report: { access: 'write', mcp: { readOnlyHint: false, destructiveHint: false, idempotentHint: true } },
  claim_release: { access: 'write', mcp: { readOnlyHint: false, destructiveHint: true, idempotentHint: true } },
  claim_handoff: { access: 'write', mcp: { readOnlyHint: false, destructiveHint: true, idempotentHint: true } },
  land_order_add: { access: 'write', mcp: { readOnlyHint: false, destructiveHint: false, idempotentHint: true } },
  land_order_remove: { access: 'write', mcp: { readOnlyHint: false, destructiveHint: true, idempotentHint: true } },
  land_order_list: { access: 'read', mcp: { readOnlyHint: true, destructiveHint: false, idempotentHint: true } },
  resource_add: { access: 'write', mcp: { readOnlyHint: false, destructiveHint: false, idempotentHint: true } },
  resource_update: { access: 'write', mcp: { readOnlyHint: false, destructiveHint: false, idempotentHint: true } },
  resource_list: { access: 'read', mcp: { readOnlyHint: true, destructiveHint: false, idempotentHint: true } },
  resource_live: { access: 'read', mcp: { readOnlyHint: true, destructiveHint: false, idempotentHint: true } },
  item_add: { access: 'write', mcp: { readOnlyHint: false, destructiveHint: false, idempotentHint: true } },
  item_resolve: { access: 'write', mcp: { readOnlyHint: false, destructiveHint: false, idempotentHint: true } },
  // Agents add and list the owner's tasks. No operation changes one: the pages do, through executeScreenOperation.
  my_task_add: { access: 'write', mcp: { readOnlyHint: false, destructiveHint: false, idempotentHint: true } },
  my_task_list: { access: 'read', mcp: { readOnlyHint: true, destructiveHint: false, idempotentHint: true } },
  projects: { access: 'read', mcp: { readOnlyHint: true, destructiveHint: false, idempotentHint: true } },
  project_rename: { access: 'write', mcp: { readOnlyHint: false, destructiveHint: true, idempotentHint: true } },
  // A role grants nothing, so a write here is an ordinary agent write: no row is owner-only.
  role_put: { access: 'write', mcp: { readOnlyHint: false, destructiveHint: false, idempotentHint: true } },
  role_show: { access: 'read', mcp: { readOnlyHint: true, destructiveHint: false, idempotentHint: true } },
  role_list: { access: 'read', mcp: { readOnlyHint: true, destructiveHint: false, idempotentHint: true } },
  role_hold: { access: 'write', mcp: { readOnlyHint: false, destructiveHint: false, idempotentHint: true } },
  role_report: { access: 'write', mcp: { readOnlyHint: false, destructiveHint: false, idempotentHint: true } },
  role_leave: { access: 'write', mcp: { readOnlyHint: false, destructiveHint: true, idempotentHint: true } },
  team_context: { access: 'read', mcp: { readOnlyHint: true, destructiveHint: false, idempotentHint: true } },
  team_start: { access: 'write', mcp: { readOnlyHint: false, destructiveHint: false, idempotentHint: true } },
  team_update: { access: 'write', mcp: { readOnlyHint: false, destructiveHint: false, idempotentHint: true } },
  team_ask: { access: 'write', mcp: { readOnlyHint: false, destructiveHint: false, idempotentHint: true } },
  team_handoff: { access: 'write', mcp: { readOnlyHint: false, destructiveHint: false, idempotentHint: true } },
  team_done: { access: 'write', mcp: { readOnlyHint: false, destructiveHint: true, idempotentHint: true } },
  changes: { access: 'read', mcp: { readOnlyHint: true, destructiveHint: false, idempotentHint: true } },
  wait: { access: 'read', mcp: { readOnlyHint: true, destructiveHint: false, idempotentHint: true } },
} satisfies Record<Operation['op'], OperationPolicy>;

function hasOperationPolicy(name: string): name is Operation['op'] {
  return Object.hasOwn(operationPolicy, name);
}

export function requiresExplicitLocalActor(name: string): boolean {
  return hasOperationPolicy(name) && operationPolicy[name].access === 'write';
}

export function operationAccess(name: Operation['op']): OperationAccess {
  return operationPolicy[name].access;
}

export function mcpAnnotationsFor(name: string) {
  if (!hasOperationPolicy(name)) throw new Error(`Missing operation policy for ${name}`);
  return { ...operationPolicy[name].mcp, openWorldHint: false };
}
