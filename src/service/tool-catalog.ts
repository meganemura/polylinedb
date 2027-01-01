import { d1Executor, type D1DatabaseLike } from './d1.ts';

// Discovery is independent of authorization. Keep the full dispatcher intact.
const daily = new Set([
  'actor', 'pd_run', 'agent_register', 'check', 'send', 'inbox', 'request_update',
  'team_board', 'team_role_join', 'team_role_define', 'team_role_update',
  'team_mission_review', 'forum', 'team_leader_set', 'team_reorganize', 'team_retire', 'team_relief', 'team_launch', 'team_return', 'team_close_role',
  'department',
  'create', 'show', 'list', 'update', 'comment', 'close',
  'claim_acquire', 'claim_release', 'claim_report', 'claim_renew', 'changes', 'wait',
  'memory_context', 'memory_show', 'memory_update', 'memory_search', 'memory_create',
  'dependency_worklist', 'team_job_review', 'my_task_add', 'my_task_list',
]);

// Make room only for image tools actually offered to this caller. team_return keeps its place:
// a paused session has no other way back, and pd_run names it.
function advertised(name: string, images: readonly {name: string}[]) {
  if (name === 'image_get' || name === 'image_reserve' || name === 'image_complete') {
    return images.some(tool => tool.name === name);
  }
  if (name === 'team_leader_set' && images.some(t => t.name === 'image_get')) return false;
  if (name === 'team_close_role' && images.some(t => t.name === 'image_reserve')) return false;
  return daily.has(name);
}

export function catalog<T extends { name: string }>(url: string, available: T[]) {
  return new URL(url).searchParams.get('tools') === 'all' ? available : available.filter(t => advertised(t.name, available));
}

// Called only after the dispatcher has matched the name against its registry.
// Count attempts, including failures and retries, on both discovery profiles.
export async function countHidden(db: D1DatabaseLike, name: string, images: readonly {name: string}[] = []) {
  if (advertised(name, images)) return;
  try {
    await d1Executor(db).batch([{
      sql: `INSERT INTO hidden_tool_usage(day,tool,calls) VALUES (date('now'),?,1)
        ON CONFLICT(day,tool) DO UPDATE SET calls=calls+1`,
      params:[name],
    }]);
  } catch {
    // Availability wins. Exclude incomplete days from removal decisions.
    console.warn({event:'tool_count_unavailable'});
  }
}
