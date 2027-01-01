// Owns one authenticated operation request and its response boundary. Login and retries belong to callers.
// Four older-Worker answers are the exceptions: a show without `claim` completes with one claim_show request,
// and a search rejected for `with_matches`, a show or list rejected for `with_land_order`, or a release rejected for `expired_noop` runs once more without that field.
// A list rejected for `claimed` is not retried, because a page without that filter would answer a different question.
// A comment rejected for its handle, via, or reply_to is not retried either, because without them an older Worker would post without the attribution or the reply.
// A close or update rejected for `resources_reason` is not retried either, because without it an older Worker would close with no recorded reason.
// A create rejected for `discovered_from` is not retried either, because without it an older Worker would file the issue with no record of where it was found.
import { PolylinedbError, type Comment, type Issue, type SearchMatch, type ShownComment, type Star } from '../records/index.ts';
import { briefRow, issueCounts, issueRow, commentRow, shownCommentRow, starRow, issueSortKey } from '../records/persistence/persistence.ts';
import type { Operation, OperationResult } from '../records/index.ts';
import { memoryRow } from '../records/persistence/persistence.ts';
import { parseMemoryId, parseMemoryRevision, observedMemoryProject } from '../records/index.ts';
import type { Memory, MemoryContext } from '../records/index.ts';
import { fields } from '../records/persistence/persistence.ts';
import { parseIssueId, parseRequestId } from '../records/index.ts';
import { statuses } from '../records/persistence/persistence.ts';
import { claimRow, resourceRow } from '../records/persistence/persistence.ts';
import { activityKinds, itemKinds, itemStates, parseIncarnation, ownerWaitDependentLimit, runStates, waitPageLimit } from '../records/index.ts';
import { parseRoleSlug, teamStates } from '../records/index.ts';
import { holdRow, roleRow } from '../records/persistence/persistence.ts';
import type { Hold, OwnedIssue, Role, RunState, TeamRow } from '../records/index.ts';
import type { MyTask } from '../records/index.ts';
import type { Item, OpenAsk } from '../records/index.ts';
import type { Claim, ClaimInspection, ReportedActivity, Run, ChangeEvent, ChangeReport, LandOrder, LandOrderNeighbor, LandOrderWarning, Resource, ResourceList } from '../records/index.ts';

const responseLimit = 8 * 1024 * 1024;
const timeoutMs = 30_000;
const invalid = (): never => { throw new PolylinedbError('cloud_invalid_response', 'The cloud returned an invalid operation response.', 502); };
function object(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return invalid();
  return value as Record<string, unknown>;
}
// A Worker may add response fields before every client knows them, so each decoder names the keys it reads and drops the rest.
// Required keys, their types, discriminators, and ID echoes stay strict: a Worker must not remove, rename, or retype them.
function known(value: unknown, required: readonly string[], optional: readonly string[] = []): Record<string, unknown> {
  const row = object(value);
  if (required.some(key => !Object.hasOwn(row, key))) return invalid();
  return Object.fromEntries([...required, ...optional].filter(key => Object.hasOwn(row, key)).map(key => [key, row[key]]));
}
// The client asks for the closure. A Worker that ignores the request sends neither key, and the issue then has none.
function issue(value: unknown): Issue {
  const row = known(value, ['id', ...fields, 'versions', 'created_at', 'created_by', 'updated_at', 'updated_by'], ['closed_at', 'closed_by']);
  if (Object.hasOwn(row, 'closed_at') !== Object.hasOwn(row, 'closed_by')) return invalid();
  const versions = known(row.versions, fields);
  const parsed = issueRow({ ...row, labels_json: JSON.stringify(row.labels), ...Object.fromEntries(fields.map(field => [`${field}_v`, versions[field]])) });
  if (JSON.stringify(parsed.labels) !== JSON.stringify(row.labels)) return invalid();
  return parsed;
}
// A Worker from before comment edits sends none of the edit fields, and one from before posts none of the post or star fields; the comment then has none.
// commentRow refuses a partial group.
function comment(value: unknown): Comment {
  return commentRow(known(value, ['id', 'issue_id', 'body', 'created_at', 'created_by'], ['version', 'updated_at', 'updated_by', 'handle', 'via', 'reply_to', 'stars', 'starrers']));
}
const commentKeys = ['id', 'issue_id', 'body', 'created_at', 'created_by', 'version', 'updated_at', 'updated_by', 'handle', 'via', 'reply_to', 'stars', 'starrers'];
// A post comes from a Worker that knows posts, so it carries every group.
function post(value: unknown): ShownComment { return shownCommentRow(known(value, commentKeys)); }
function star(value: unknown, operation: Operation): Star {
  const current = starRow(known(value, ['comment_id', 'starrer', 'handle', 'actor', 'created_at']));
  // Without a handle the starrer is the caller's actor, which the client does not know, so only the handle is checked.
  if ((operation.op !== 'star' && operation.op !== 'unstar') || current.comment_id !== operation.comment_id || current.handle !== (operation.handle ?? null)) return invalid();
  return current;
}
function editedComment(value: unknown, operation: Operation): Comment & { version: number } {
  const current = comment(value);
  if (operation.op !== 'comment_edit' || current.id !== operation.comment_id || current.issue_id !== operation.id || current.version === undefined) return invalid();
  return { ...current, version: current.version };
}
function words(value: unknown): string { return typeof value === 'string' && value.length > 0 ? value : invalid(); }
const textOrNull = (value: unknown): string | null => value === null || typeof value === 'string' ? value : invalid();
function myTask(value: unknown): MyTask {
  const row = known(value, ['id', 'title', 'note', 'due', 'priority', 'added_by', 'status', 'done_at']);
  if (row.status !== 'open' && row.status !== 'done') return invalid();
  return { id: parseIssueId(row.id), title: words(row.title), note: textOrNull(row.note) ?? invalid(), due: textOrNull(row.due), priority: count(row.priority, 0), added_by: textOrNull(row.added_by),
    status: row.status, done_at: textOrNull(row.done_at) };
}
function memory(value: unknown): Memory {
  return memoryRow(known(value, ['id', 'project', 'title', 'body', 'version', 'created_at', 'created_by', 'updated_at', 'updated_by']));
}
function searchMatch(value: unknown, issues: readonly Issue[]): SearchMatch {
  const row = object(value);
  const located = known(row, row.location === 'comment' ? ['issue_id', 'location', 'comment_id', 'excerpt'] : ['issue_id', 'location', 'excerpt']);
  const issue_id = parseIssueId(located.issue_id);
  if (!issues.some(issue => issue.id === issue_id) || typeof located.excerpt !== 'string' || /\p{Cc}/u.test(located.excerpt)) return invalid();
  if (located.location === 'comment') return { issue_id, location: 'comment', comment_id: parseRequestId(located.comment_id), excerpt: located.excerpt };
  if (located.location !== 'body') return invalid();
  return { issue_id, location: 'body', excerpt: located.excerpt };
}
const claimKeys = ['issue_id', 'incarnation', 'session_id', 'generation', 'actor', 'agent_label', 'revision', 'acquired_at', 'changed_at', 'expires_at', 'released_at'];
function claim(value: unknown): Claim { return claimRow(known(value, claimKeys)); }
// A Worker from before reports sends no run. A run never comes without a lease.
function claimInspection(value: unknown): ClaimInspection {
  const row = known(value, ['issue_id', 'store_incarnation', 'observed_at', 'state', 'lease'], ['run']);
  const issue_id = parseIssueId(row.issue_id); const store_incarnation = parseIncarnation(row.store_incarnation);
  if (typeof row.observed_at !== 'number' || !Number.isSafeInteger(row.observed_at) || row.observed_at < 0) return invalid();
  const lease = row.lease === null ? null : claim(row.lease);
  if (lease && lease.issue_id !== issue_id) return invalid();
  const state = lease === null ? 'never_claimed' : lease.incarnation !== store_incarnation ? 'invalidated' : lease.released_at !== null ? 'released' : lease.expires_at <= row.observed_at ? 'expired' : 'active';
  if (row.state !== state || (lease === null && Object.hasOwn(row, 'run'))) return invalid();
  return { issue_id, store_incarnation, observed_at: row.observed_at, state, lease, ...(Object.hasOwn(row, 'run') ? { run: claimRun(row.run) } : {}) };
}
function claimRun(value: unknown): Run {
  const row = known(value, ['state', 'quiet_after', 'last']);
  const state = runStates.find(state => state === row.state);
  if (state === undefined) return invalid();
  return { state, quiet_after: count(row.quiet_after, 1), last: row.last === null ? null : reportedActivity(row.last) };
}
function reportedActivity(value: unknown): ReportedActivity {
  const row = known(value, ['kind', 'text', 'at']);
  return { ...changeReport(row), at: count(row.at, 0) };
}
function changeReport(value: unknown): ChangeReport {
  const row = known(value, ['kind', 'text']);
  const kind = activityKinds.find(kind => kind === row.kind);
  if (kind === undefined || typeof row.text !== 'string' || !row.text.trim() || /\p{Cc}/u.test(row.text) || new TextEncoder().encode(row.text).length > 200) return invalid();
  return { kind, text: row.text };
}
const count = (value: unknown, minimum: number): number => typeof value === 'number' && Number.isSafeInteger(value) && value >= minimum ? value : invalid();
const itemText = (value: unknown): string => typeof value === 'string' && value.length > 0 && new TextEncoder().encode(value).length <= 4096 ? value : invalid();
const optionalItemText = (value: unknown): string | null => value === null ? null : itemText(value);
function itemOptions(value: unknown): string[] | null {
  if (value === null) return null;
  if (!Array.isArray(value) || value.length < 2 || value.length > 8) return invalid();
  return value.map(itemText);
}
function item(value: unknown): Item {
  const row = known(value, ['n', 'kind', 'text', 'options', 'recommended', 'state', 'answer', 'note', 'created_at', 'created_by', 'resolved_at', 'resolved_by']);
  const kind = itemKinds.find(kind => kind === row.kind) ?? invalid();
  const state = itemStates.find(state => state === row.state) ?? invalid();
  const options = itemOptions(row.options); const recommended = optionalItemText(row.recommended);
  const resolved_at = optionalItemText(row.resolved_at); const resolved_by = optionalItemText(row.resolved_by); const answer = optionalItemText(row.answer);
  if ((kind !== 'ask' && options !== null) || (recommended !== null && !options?.includes(recommended)) || (state === 'open') !== (resolved_at === null)
    || (resolved_at === null) !== (resolved_by === null) || (state === 'answered') !== (answer !== null)) return invalid();
  return { n: count(row.n, 1), kind, text: itemText(row.text), options, recommended, state, answer, note: optionalItemText(row.note),
    created_at: itemText(row.created_at), created_by: itemText(row.created_by), resolved_at, resolved_by };
}
function items(value: unknown): Item[] {
  if (!Array.isArray(value)) return invalid();
  const parsed = value.map(item);
  if (parsed.some((current, index) => index > 0 && current.n <= (parsed[index - 1]?.n ?? 0))) return invalid();
  return parsed;
}
function openAsks(value: unknown): OpenAsk[] {
  if (!Array.isArray(value)) return invalid();
  return value.map(entry => {
    const row = known(entry, ['n', 'text', 'options', 'recommended']);
    const options = itemOptions(row.options); const recommended = optionalItemText(row.recommended);
    if (recommended !== null && !options?.includes(recommended)) return invalid();
    return { n: count(row.n, 1), text: itemText(row.text), options, recommended };
  });
}
function discovery(from: unknown, found: unknown, shown: string): { discovered_from: string | null; discovered: string[] } {
  const discovered_from = from === null ? null : parseIssueId(from);
  if (!Array.isArray(found) || discovered_from === shown) return invalid();
  const discovered = found.map(value => parseIssueId(value));
  if (discovered.some((id, index) => id === shown || (index > 0 && issueSortKey(id) <= issueSortKey(discovered[index - 1] ?? '')))) return invalid();
  return { discovered_from, discovered };
}
// A later Worker may record a kind or name a field that this client does not know, so both are checked only as names.
const changeName = (value: unknown): string => typeof value === 'string' && /^[a-z][a-z0-9_]{0,63}$/.test(value) ? value : invalid();
function changeEvent(value: unknown, incarnation: string): ChangeEvent {
  const row = known(value, ['seq', 'incarnation', 'issue_id', 'kind', 'fields', 'occurred_at', 'actor'], ['relation', 'report']);
  if (row.incarnation !== incarnation || !Array.isArray(row.fields) || row.fields.length > 64
    || typeof row.actor !== 'string' || !row.actor.trim() || row.actor.length > 4096 || /\p{Cc}/u.test(row.actor)
    || (row.kind === 'claim_reported') !== (row.report !== undefined)) return invalid();
  return { seq: count(row.seq, 1), incarnation, issue_id: parseIssueId(row.issue_id), kind: changeName(row.kind), fields: row.fields.map(changeName),
    ...(row.relation === undefined ? {} : { relation: changeName(row.relation) }), ...(row.report === undefined ? {} : { report: changeReport(row.report) }),
    occurred_at: count(row.occurred_at, 0), actor: row.actor };
}
function neighbor(value: unknown): LandOrderNeighbor {
  const row = known(value, ['id', 'project', 'status']);
  const status = statuses.find(status => status === row.status);
  if (typeof row.project !== 'string' || !row.project.trim() || /\p{Cc}/u.test(row.project) || new TextEncoder().encode(row.project).length > 256 || status === undefined) return invalid();
  return { id: parseIssueId(row.id), project: row.project, status };
}
function landOrder(value: unknown, issueId: string): LandOrder {
  const row = known(value, ['issue_id', 'revision', 'after', 'before']);
  if (row.issue_id !== issueId || !Array.isArray(row.after) || !Array.isArray(row.before)) return invalid();
  const after = row.after.map(neighbor); const before = row.before.map(neighbor);
  for (const side of [after, before]) {
    let previous = '';
    for (const entry of side) { const sort = issueSortKey(entry.id); if (entry.id === issueId || sort <= previous) return invalid(); previous = sort; }
  }
  return { issue_id: issueId, revision: count(row.revision, 1), after, before };
}
const resourceKeys = ['issue_id', 'seq', 'kind', 'name', 'external_id', 'created_at', 'deleted_at', 'verified_deleted_at', 'verified_by', 'evidence', 'added_at', 'added_by', 'state'];
function resourceEntries(value: unknown, issueId: string): Resource[] {
  if (!Array.isArray(value)) return invalid();
  let previous = 0;
  return value.map(entry => {
    const row = known(entry, resourceKeys);
    let parsed: Resource;
    try { parsed = resourceRow(row); } catch { return invalid(); }
    if (parsed.issue_id !== issueId || parsed.state !== row.state || parsed.seq <= previous) return invalid();
    previous = parsed.seq;
    return parsed;
  });
}
function resourceList(value: unknown, issueId: string): ResourceList {
  const row = known(value, ['issue_id', 'revision', 'resources']);
  if (row.issue_id !== issueId) return invalid();
  return { issue_id: issueId, revision: count(row.revision, 1), resources: resourceEntries(row.resources, issueId) };
}
// An older Worker omits the warnings; a newer one sends each unlanded predecessor once, in issue order.
function landOrderWarnings(value: unknown, issueId: string): LandOrderWarning[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) return invalid();
  let previous = '';
  return value.map(entry => {
    const row = known(entry, ['id', 'status']);
    const status = statuses.find(status => status === row.status);
    const id = parseIssueId(row.id); const sort = issueSortKey(id);
    if (status === undefined || status === 'closed' || id === issueId || sort <= previous) return invalid();
    previous = sort;
    return { id, status };
  });
}
// A Worker that reports blockers on acquisition sends sorted active blocker IDs. An older Worker omits the field.
function openBlockers(value: unknown, dependent: string): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const ids: string[] = [];
  let previous = '';
  for (const id of value.map(item => parseIssueId(item))) { const sort = issueSortKey(id); if (id === dependent || sort <= previous) return undefined; previous = sort; ids.push(id); }
  return ids;
}
// A Worker that followed a moved project name or an old issue key says so; an older Worker never does.
// A role's own values, as its project's board shows them. A hold is checked against the request that opened it.
function roleRecord(value: unknown, operation: { project: string; slug: string }): Role {
  const row = known(value, ['project', 'slug', 'title', 'charter', 'reports_to', 'version', 'created_at', 'created_by', 'updated_at', 'updated_by']);
  if (row.project !== operation.project || row.slug !== operation.slug) return invalid();
  return roleRow(row);
}
// The wire carries the newest report as one object, so it is read back into the columns holdRow validates.
function holdRecord(value: unknown): Hold {
  const row = known(value, ['hold_id', 'project', 'slug', 'actor', 'agent_label', 'session_id', 'started_at', 'ended_at', 'end_reason', 'report']);
  const report = row.report === null ? {} : known(row.report, ['kind', 'text', 'waiting_on', 'next_wake_at', 'at']);
  const hold = holdRow({ ...row, report_kind: row.report === null ? null : report.kind, report_text: report.text ?? null,
    waiting_on: report.waiting_on ?? null, next_wake_at: report.next_wake_at ?? null, reported_at: report.at ?? null });
  if ((hold.ended_at === null) !== (hold.end_reason === null)) return invalid();
  return hold;
}
function holds(value: unknown): Hold[] {
  if (!Array.isArray(value)) return invalid();
  return value.map(holdRecord);
}
function ownedIssues(value: unknown): OwnedIssue[] {
  if (!Array.isArray(value)) return invalid();
  return value.map(entry => {
    const row = known(entry, ['id', 'title', 'status', 'priority', 'run']);
    const status = statuses.find(status => status === row.status);
    if (status === undefined || status === 'closed' || typeof row.title !== 'string') return invalid();
    return { id: parseIssueId(row.id), title: row.title, status, priority: count(row.priority, 0), run: row.run === null ? null : claimRun(row.run) };
  });
}
function teamRows(value: unknown): TeamRow[] {
  if (!Array.isArray(value)) return invalid();
  return value.map(entry => {
    const row = known(entry, ['slug', 'title', 'reports_to', 'state', 'holder', 'owned', 'runs', 'last_activity']);
    const state = teamStates.find(state => state === row.state);
    const counts = known(row.owned, ['open', 'in_progress', 'claimed']);
    const runs = known(row.runs, [...runStates]);
    if (state === undefined || typeof row.title !== 'string') return invalid();
    const holder = row.holder === null ? null : holdRecord(row.holder);
    if (state === 'unheld' ? holder !== null : holder === null || holder.ended_at !== null) return invalid();
    return { slug: parseRoleSlug(row.slug), title: row.title, reports_to: row.reports_to === null ? null : parseRoleSlug(row.reports_to), state, holder,
      owned: { open: count(counts.open, 0), in_progress: count(counts.in_progress, 0), claimed: count(counts.claimed, 0) },
      runs: Object.fromEntries(runStates.map(name => [name, count(runs[name], 0)])) as Record<RunState, number>,
      last_activity: row.last_activity === null ? null : count(row.last_activity, 0) };
  });
}
function result(operation: Operation, value: unknown): OperationResult {
  const row = object(value);
  const { project_moved, key_moved, ...rest } = row;
  const notes: { project_moved?: { from: string; to: string }; key_moved?: { from: string; to: string }[] } = {};
  if (project_moved !== undefined) {
    const moved = known(project_moved, ['from', 'to']);
    if (typeof moved.from !== 'string' || moved.from.length === 0 || typeof moved.to !== 'string' || moved.to.length === 0) return invalid();
    notes.project_moved = { from: moved.from, to: moved.to };
  }
  if (key_moved !== undefined) {
    if (!Array.isArray(key_moved)) return invalid();
    notes.key_moved = key_moved.map(entry => { const moved = known(entry, ['from', 'to']); return { from: parseIssueId(moved.from), to: parseIssueId(moved.to) }; });
  }
  // The result names the current project and keys, so the decoder checks it against the request as the Worker followed it.
  const keys = new Map((notes.key_moved ?? []).map(moved => [moved.from, moved.to]));
  const follow = (input: unknown): unknown => typeof input === 'string' ? keys.get(input) ?? input
    : Array.isArray(input) ? input.map(follow)
    : input !== null && typeof input === 'object' ? Object.fromEntries(Object.entries(input).map(([key, entry]) => [key, key === 'body' || key === 'text' ? entry : follow(entry)])) : input;
  let followed = (keys.size ? follow(operation) : operation) as Operation;
  if (notes.project_moved && 'project' in followed && followed.project === notes.project_moved.from) followed = { ...followed, project: notes.project_moved.to } as Operation;
  return { ...noted(followed, rest), ...notes };
}
function noted(operation: Operation, value: unknown): OperationResult {
  if ('observed_memory_revision' in operation && operation.observed_memory_revision !== undefined) {
    const row = object(value);
    const { memory_freshness, ...base } = row;
    const output = basicResult(operation, base);
    const freshness = known(memory_freshness, ['status', 'project'], ['reason']);
    if (typeof freshness.project !== 'string' || !freshness.project.trim() || new TextEncoder().encode(freshness.project).length > 256 || /\p{Cc}/u.test(freshness.project)) return invalid();
    const expectedProject = 'issue' in output ? output.issue.project : ('project' in operation ? operation.project : undefined) ?? observedMemoryProject(operation.observed_memory_revision);
    if (operation.op !== 'comment' && operation.op !== 'comment_edit' && freshness.project !== expectedProject) return invalid();
    const observedProject = observedMemoryProject(operation.observed_memory_revision);
    if (freshness.status === 'current' && freshness.project !== observedProject) return invalid();
    if (freshness.status === 'stale' && (freshness.reason === 'project_changed') !== (freshness.project !== observedProject)) return invalid();
    if (freshness.status === 'current' || freshness.status === 'unavailable') return { ...output, memory_freshness: { status: freshness.status, project: freshness.project } };
    if (freshness.status === 'stale' && (freshness.reason === 'memory_changed' || freshness.reason === 'project_changed' || freshness.reason === 'store_changed')) return { ...output, memory_freshness: { status: 'stale', project: freshness.project, reason: freshness.reason } };
    return invalid();
  }
  return basicResult(operation, value);
}
function basicResult(operation: Operation, value: unknown): OperationResult {
  switch (operation.op) {
    case 'claim_show': {
      const current = claimInspection(known(value, ['claim']).claim);
      if (current.issue_id !== operation.issue_id) return invalid();
      return { claim: current };
    }
    case 'claim_list': {
      const row = known(value, ['claims', 'next_cursor']);
      if (!Array.isArray(row.claims) || row.claims.length > operation.limit) return invalid();
      const claims = row.claims.map(claimInspection);
      let previous = operation.after === undefined ? '' : issueSortKey(operation.after);
      for (const current of claims) { const sort = issueSortKey(current.issue_id); if (sort <= previous) return invalid(); previous = sort; }
      const next_cursor = row.next_cursor === null ? null : parseIssueId(row.next_cursor);
      if (next_cursor !== null && (claims.length !== operation.limit || next_cursor !== claims.at(-1)?.issue_id)) return invalid();
      return { claims, next_cursor };
    }
    case 'claim_acquire': case 'claim_renew': case 'claim_release': {
      if (operation.op === 'claim_release') {
        const raw = object(value);
        if (Object.hasOwn(raw, 'released')) {
          if (Object.hasOwn(raw, 'claim_receipt') || raw.released !== false) return invalid();
          const current = claimInspection(known(raw, ['released', 'current']).current);
          const proof = operation.claim_proof;
          if (current.state !== 'expired' || current.issue_id !== proof.issue_id || current.lease === null
            || current.lease.incarnation !== proof.incarnation || current.lease.session_id !== proof.session_id
            || current.lease.generation !== proof.generation || current.lease.released_at !== null) return invalid();
          return { released: false, current };
        }
      }
      const response = known(value, ['claim_receipt'], operation.op === 'claim_acquire' ? ['open_blockers', 'previous_lease', 'open_asks'] : []);
      // A Worker from before asks sends no open_asks, and the result then has none.
      const asks = operation.op === 'claim_acquire' && Object.hasOwn(response, 'open_asks') ? { open_asks: openAsks(response.open_asks) } : {};
      const blockers = operation.op === 'claim_acquire' && Object.hasOwn(response, 'open_blockers') ? openBlockers(response.open_blockers, operation.issue_id) : undefined;
      if (operation.op === 'claim_acquire' && Object.hasOwn(response, 'open_blockers') && blockers === undefined) return invalid();
      const row = known(response.claim_receipt, [...claimKeys, 'outcome']);
      const { outcome, ...owner } = row; const parsed = claim(owner);
      const expected = operation.op === 'claim_acquire' ? 'acquired' : operation.op === 'claim_renew' ? 'renewed' : 'released';
      if (outcome !== expected || (outcome === 'released') !== (parsed.released_at !== null)) return invalid();
      if (operation.op === 'claim_acquire') {
        if (parsed.issue_id !== operation.issue_id || parsed.incarnation !== operation.incarnation || parsed.session_id !== operation.session_id || parsed.agent_label !== operation.agent_label || parsed.expires_at !== parsed.changed_at + operation.ttl || parsed.acquired_at !== parsed.changed_at) return invalid();
      } else {
        const proof = operation.claim_proof;
        if (parsed.issue_id !== proof.issue_id || parsed.incarnation !== proof.incarnation || parsed.session_id !== proof.session_id || parsed.generation !== proof.generation || parsed.revision !== operation.expected_revision + 1 || (operation.op === 'claim_renew' && parsed.expires_at !== parsed.changed_at + operation.ttl)) return invalid();
      }
      if (expected === 'released' && parsed.released_at !== null) return { claim_receipt: { ...parsed, outcome: expected, released_at: parsed.released_at } };
      if (expected !== 'released' && parsed.released_at === null) {
        const claim_receipt = { ...parsed, outcome: expected, released_at: null } as const;
        if (operation.op !== 'claim_acquire' || !Object.hasOwn(response, 'previous_lease')) return blockers === undefined ? { claim_receipt } : { claim_receipt, open_blockers: blockers, ...asks };
        const previous_lease = response.previous_lease === null ? null : claim(response.previous_lease);
        if (previous_lease !== null && (previous_lease.issue_id !== parsed.issue_id || previous_lease.incarnation !== parsed.incarnation
          || previous_lease.released_at !== null || previous_lease.generation >= parsed.generation)) return invalid();
        return blockers === undefined ? { claim_receipt, previous_lease } : { claim_receipt, open_blockers: blockers, ...asks, previous_lease };
      }
      return invalid();
    }
    case 'claim_report': {
      const { outcome, ...owner } = known(known(value, ['claim_receipt']).claim_receipt, [...claimKeys, 'outcome']); const parsed = claim(owner);
      const proof = operation.claim_proof;
      if (outcome !== 'renewed' || parsed.released_at !== null || parsed.issue_id !== proof.issue_id || parsed.incarnation !== proof.incarnation
        || parsed.session_id !== proof.session_id || parsed.generation !== proof.generation) return invalid();
      return { claim_receipt: { ...parsed, outcome, released_at: null } };
    }
    case 'changes': case 'wait': {
      const row = known(value, ['incarnation', 'changes', 'next_since']);
      const incarnation = parseIncarnation(row.incarnation);
      const limit = operation.op === 'changes' ? (operation.head === true ? 0 : operation.limit) : waitPageLimit;
      if ((operation.incarnation !== undefined && incarnation !== operation.incarnation) || !Array.isArray(row.changes) || row.changes.length > limit) return invalid();
      const changes = row.changes.map(entry => changeEvent(entry, incarnation));
      let previous = operation.since;
      for (const change of changes) {
        if (change.seq <= previous || (operation.issue_ids !== undefined && !operation.issue_ids.includes(change.issue_id))
          || (operation.kinds !== undefined && !operation.kinds.some(kind => kind === change.kind))) return invalid();
        previous = change.seq;
      }
      return { incarnation, changes, next_since: count(row.next_since, previous) };
    }
    case 'dependency_add': case 'dependency_remove': {
      const row = known(known(value, ['dependency']).dependency, ['dependent_id', 'blocker_id', 'revision', 'outcome']);
      if (row.dependent_id !== operation.dependent_id || row.blocker_id !== operation.blocker_id || row.revision !== operation.expected_revision + 1) return invalid();
      if (operation.op === 'dependency_add' && row.outcome !== 'added' && row.outcome !== 'already_present') return invalid();
      if (operation.op === 'dependency_remove' && row.outcome !== 'removed' && row.outcome !== 'already_absent') return invalid();
      if (row.outcome !== 'added' && row.outcome !== 'already_present' && row.outcome !== 'removed' && row.outcome !== 'already_absent') return invalid();
      return { dependency: { dependent_id: operation.dependent_id, blocker_id: operation.blocker_id, revision: operation.expected_revision + 1, outcome: row.outcome } };
    }
    case 'dependency_list': {
      const row = known(value, ['dependent_id', 'revision', 'blockers', 'next_cursor']);
      if (row.dependent_id !== operation.dependent_id || typeof row.revision !== 'number' || !Number.isSafeInteger(row.revision) || row.revision < 1 || !Array.isArray(row.blockers) || row.blockers.length > operation.limit) return invalid();
      const blockers = row.blockers.map(value => {
        const blocker = known(value, ['id', 'project', 'status']);
        if (typeof blocker.project !== 'string' || !blocker.project.trim() || /\p{Cc}/u.test(blocker.project) || new TextEncoder().encode(blocker.project).length > 256) return invalid();
        const status = statuses.find(status => status === blocker.status);
        if (status === undefined) return invalid();
        return { id: parseIssueId(blocker.id), project: blocker.project, status };
      });
      let previous = operation.after === undefined ? '' : issueSortKey(operation.after);
      for (const blocker of blockers) { const sort = issueSortKey(blocker.id); if (sort <= previous) return invalid(); previous = sort; }
      const next_cursor = row.next_cursor === null ? null : parseIssueId(row.next_cursor);
      if (next_cursor !== null && (blockers.length !== operation.limit || next_cursor !== blockers.at(-1)?.id)) return invalid();
      return { dependent_id: operation.dependent_id, revision: row.revision, blockers, next_cursor };
    }
    case 'dependency_owner_waits': {
      const row = known(value, ['waits', 'next_cursor']);
      if (!Array.isArray(row.waits) || row.waits.length > operation.limit) return invalid();
      let previous = operation.after === undefined ? '' : issueSortKey(operation.after);
      const waits = row.waits.map(entry => {
        const wait = known(entry, ['issue', 'dependents', 'dependents_next']);
        const current = issue(wait.issue); const sort = issueSortKey(current.id);
        if (sort <= previous || current.status === 'closed' || (operation.tool !== undefined && current.tool !== operation.tool) || (operation.project !== undefined && current.project !== operation.project)
          || !Array.isArray(wait.dependents) || wait.dependents.length > ownerWaitDependentLimit) return invalid();
        previous = sort;
        let last = '';
        const dependents = wait.dependents.map(value => {
          const dependent = known(value, ['id', 'project', 'status']);
          const status = statuses.find(status => status === dependent.status);
          if (typeof dependent.project !== 'string' || !dependent.project.trim() || /\p{Cc}/u.test(dependent.project) || new TextEncoder().encode(dependent.project).length > 256 || status === undefined || status === 'closed') return invalid();
          const id = parseIssueId(dependent.id); const key = issueSortKey(id);
          if (key <= last) return invalid();
          last = key;
          return { id, project: dependent.project, status };
        });
        const dependents_next = wait.dependents_next === null ? null : parseIssueId(wait.dependents_next);
        if (dependents_next !== null && (dependents.length !== ownerWaitDependentLimit || dependents_next !== dependents.at(-1)?.id)) return invalid();
        return { issue: current, dependents, dependents_next };
      });
      const next_cursor = row.next_cursor === null ? null : parseIssueId(row.next_cursor);
      if (next_cursor !== null && (waits.length !== operation.limit || next_cursor !== waits.at(-1)?.issue.id)) return invalid();
      return { waits, next_cursor };
    }
    case 'memory_create': case 'memory_show': case 'memory_update': {
      const parsed = memory(known(value, ['memory']).memory);
      if (parsed.project !== operation.project || ('id' in operation && parsed.id !== operation.id)) return invalid();
      return { memory: parsed };
    }
    case 'memory_delete': {
      const deleted = known(known(value, ['deleted']).deleted, ['id', 'project', 'version']);
      if (deleted.id !== operation.id || deleted.project !== operation.project || deleted.version !== operation.expected) return invalid();
      return { deleted: { id: operation.id, project: operation.project, version: operation.expected } };
    }
    case 'memory_list': case 'memory_search': {
      const row = known(value, ['memories', 'next_cursor']);
      if (!Array.isArray(row.memories) || row.memories.length > operation.limit) return invalid();
      const memories = row.memories.map(memory);
      if (memories.some(entry => entry.project !== operation.project)) return invalid();
      return { memories, next_cursor: row.next_cursor === null ? null : parseMemoryId(row.next_cursor) };
    }
    case 'memory_context': {
      const row = known(value, ['project', 'store', 'memories', 'limits', 'omitted', 'next_cursor', 'notices', ...(operation.with_revision ? ['memory_revision'] : [])]);
      const store = known(row.store, ['kind', 'url']);
      const limits = known(row.limits, ['entries', 'bytes']);
      if (row.project !== operation.project || store.kind !== 'cloud' || typeof store.url !== 'string' || limits.entries !== operation.limit || limits.bytes !== operation.max_bytes
        || typeof row.omitted !== 'boolean' || !Array.isArray(row.memories) || row.memories.length > operation.limit || !Array.isArray(row.notices) || row.notices.length > 1
        || new TextEncoder().encode(JSON.stringify(value)).length > operation.max_bytes) return invalid();
      const memories = row.memories.map(memory);
      if (memories.some(entry => entry.project !== operation.project)) return invalid();
      const notices: MemoryContext['notices'] = row.notices.map(value => {
        const notice = known(value, ['code'], ['skipped_id']);
        if (notice.code !== 'entry_limit' && notice.code !== 'byte_limit') return invalid();
        return { code: notice.code, ...(notice.skipped_id === undefined ? {} : { skipped_id: parseMemoryId(notice.skipped_id) }) };
      });
      if (row.omitted !== (notices.length > 0)) return invalid();
      let revision;
      if (operation.with_revision) {
        try { revision = parseMemoryRevision(row.memory_revision); } catch { return invalid(); }
        if (observedMemoryProject(revision) !== operation.project) return invalid();
      }
      return { project: operation.project, store: { kind: 'cloud', url: store.url }, memories, limits: { entries: operation.limit, bytes: operation.max_bytes }, omitted: row.omitted,
        next_cursor: row.next_cursor === null ? null : parseMemoryId(row.next_cursor), notices, ...(revision === undefined ? {} : { memory_revision: revision }) };
    }
    case 'actor': {
      const row = known(value, ['actor']);
      if (typeof row.actor !== 'string' || !row.actor.trim() || row.actor.length > 4096 || /\p{Cc}/u.test(row.actor)) return invalid();
      return { actor: row.actor };
    }
    case 'show': {
      const withLandOrder = operation.with_land_order === true;
      // A Worker from before asks sends no items, and one from before discovery links sends neither link; the result then has none.
      const row = known(value, withLandOrder ? ['issue', 'comments', 'claim', 'land_order'] : ['issue', 'comments', 'claim'], ['items', 'discovered_from', 'discovered', ...(operation.comment_limit === undefined ? [] : ['next_comments_before'])]);
      if (!Array.isArray(row.comments)) return invalid();
      const shown = issue(row.issue); const current = claimInspection(row.claim);
      if (current.issue_id !== shown.id || shown.id !== operation.id) return invalid();
      if (Object.hasOwn(row, 'discovered_from') !== Object.hasOwn(row, 'discovered')) return invalid();
      const output = { issue: shown, comments: row.comments.map(comment), claim: current, ...(Object.hasOwn(row, 'items') ? { items: items(row.items) } : {}),
        ...(Object.hasOwn(row, 'discovered') ? discovery(row.discovered_from, row.discovered, shown.id) : {}) };
      if (operation.comment_limit !== undefined) {
        const next = row.next_comments_before;
        if (output.comments.length > operation.comment_limit || (next !== null &&
          (output.comments.length !== operation.comment_limit || next !== output.comments[0].id))) return invalid();
        Object.assign(output, { next_comments_before: next });
      }
      return withLandOrder ? { ...output, land_order: landOrder(row.land_order, shown.id) } : output;
    }
    case 'list': case 'search': case 'dependency_worklist': {
      if (operation.count_only || operation.view === 'brief') {
        const accepts = (item: { status: string; priority: number }) =>
          (operation.priority === undefined || operation.priority === item.priority) &&
          (operation.op === 'dependency_worklist'
            ? operation.state === 'ready' ? item.status === 'open' : item.status !== 'closed'
            : operation.status === undefined || operation.status === item.status);
        if (operation.count_only) {
          const { counts } = known(value, ['counts']);
          if (!Array.isArray(counts) || counts.length > statuses.length * 5) return invalid();
          const page = issueCounts(counts.map(entry => {
            const bucket = known(entry, ['status', 'priority', 'count']);
            return { ...bucket, total: bucket.count };
          }));
          const keys = page.counts.map(bucket => bucket.status + ':' + bucket.priority);
          if (new Set(keys).size !== keys.length || !page.counts.every(accepts)) return invalid();
          return page;
        }
        const row = known(value, ['issues', 'next_cursor']);
        if (!Array.isArray(row.issues) || row.issues.length > operation.limit) return invalid();
        let previous = operation.after === undefined ? '' : issueSortKey(operation.after);
        const issues = row.issues.map(entry => {
          const fields = known(entry, ['id', 'title', 'status', 'priority', 'labels', 'claim_holder', 'updated_at']);
          const item = briefRow(fields);
          const key = issueSortKey(item.id);
          if (key <= previous || !accepts(item) || JSON.stringify(fields.labels) !== JSON.stringify(item.labels)
            || (operation.label !== undefined && !item.labels.includes(operation.label))
            || (operation.op === 'list' && operation.claimed !== undefined && operation.claimed !== (item.claim_holder !== null))) return invalid();
          previous = key;
          return item;
        });
        const next_cursor = row.next_cursor === null ? null : parseIssueId(row.next_cursor);
        if (next_cursor !== null && (issues.length !== operation.limit || next_cursor !== issues.at(-1)?.id)) return invalid();
        return { issues, next_cursor };
      }
      const withMatches = operation.op === 'search' && operation.with_matches === true;
      const withLandOrder = operation.op === 'list' && operation.with_land_order === true;
      const row = known(value, withMatches ? ['issues', 'next_cursor', 'matches'] : withLandOrder ? ['issues', 'next_cursor', 'land_order'] : ['issues', 'next_cursor']);
      if (!Array.isArray(row.issues)) return invalid();
      const issues = row.issues.map(issue); const next_cursor = row.next_cursor === null ? null : parseIssueId(row.next_cursor);
      if (operation.op === 'dependency_worklist') {
        if (issues.length > operation.limit) return invalid();
        let previous = operation.after === undefined ? '' : issueSortKey(operation.after);
        for (const current of issues) {
          const sort = issueSortKey(current.id);
          if (sort <= previous || (operation.state === 'ready' ? current.status !== 'open' : current.status === 'closed') || (operation.tool !== undefined && current.tool !== operation.tool) || (operation.project !== undefined && current.project !== operation.project) || (operation.type !== undefined && current.type !== operation.type) || (operation.priority !== undefined && current.priority !== operation.priority) || (operation.label !== undefined && !current.labels.includes(operation.label))) return invalid();
          previous = sort;
        }
        if (next_cursor !== null && (issues.length !== operation.limit || next_cursor !== issues.at(-1)?.id)) return invalid();
      }
      if (withMatches) {
        if (!Array.isArray(row.matches)) return invalid();
        return { issues, next_cursor, matches: row.matches.map(match => searchMatch(match, issues)) };
      }
      if (withLandOrder) {
        if (!Array.isArray(row.land_order) || row.land_order.length !== issues.length) return invalid();
        const orders = row.land_order;
        return { issues, next_cursor, land_order: issues.map((current, index) => landOrder(orders[index], current.id)) };
      }
      return { issues, next_cursor };
    }
    case 'comment': {
      const written = comment(known(value, ['comment']).comment);
      // A Worker that accepted handle, via, or reply_to knows posts, so it echoes all three.
      const voiced = operation.handle !== undefined || operation.via !== undefined || operation.reply_to !== undefined;
      if (written.handle === undefined ? voiced
        : written.handle !== (operation.handle ?? null) || written.via !== (operation.via ?? null) || written.reply_to !== (operation.reply_to ?? null)) return invalid();
      return { comment: written };
    }
    case 'post': {
      const written = comment(known(value, ['comment']).comment);
      if (written.handle !== operation.handle || written.via !== (operation.via ?? null) || written.reply_to !== (operation.reply_to ?? null) || written.body !== operation.body) return invalid();
      return { comment: written };
    }
    case 'star': case 'unstar': {
      const row = known(value, ['star', 'outcome']);
      const outcome = (operation.op === 'star' ? ['added', 'already_present'] as const : ['removed', 'already_absent'] as const).find(outcome => outcome === row.outcome) ?? invalid();
      if (outcome === 'already_absent') return row.star === null ? { star: null, outcome } : invalid();
      return { star: star(row.star, operation), outcome };
    }
    case 'posts': {
      const row = known(value, ['posts', 'next_cursor']);
      if (!Array.isArray(row.posts) || row.posts.length > operation.limit) return invalid();
      const posts = row.posts.map(post);
      let previous: ShownComment | undefined;
      for (const current of posts) {
        if (current.handle === null || (operation.handle !== undefined && current.handle !== operation.handle) || current.stars < operation.min_stars
          || (operation.since !== undefined && current.created_at < operation.since)) return invalid();
        if (previous && !(current.created_at < previous.created_at || (current.created_at === previous.created_at && current.id < previous.id))) return invalid();
        previous = current;
      }
      const next_cursor = row.next_cursor === null ? null : parseRequestId(row.next_cursor);
      if (next_cursor !== null && (posts.length !== operation.limit || next_cursor !== posts.at(-1)?.id)) return invalid();
      return { posts, next_cursor };
    }
    case 'comment_edit': {
      const edited = comment(known(value, ['comment']).comment);
      if (edited.id !== operation.comment_id || edited.issue_id !== operation.id || edited.body !== operation.body
        || edited.version !== operation.expected + 1 || edited.updated_by !== edited.created_by) return invalid();
      return { comment: edited };
    }
    case 'claim_handoff': {
      const response = known(value, ['claim_receipt', 'handoff'], ['land_order_warnings']);
      const { outcome, ...owner } = known(response.claim_receipt, [...claimKeys, 'outcome']); const parsed = claim(owner);
      const proof = operation.claim_proof;
      if (outcome !== 'released' || parsed.released_at === null || parsed.issue_id !== proof.issue_id || parsed.incarnation !== proof.incarnation
        || parsed.session_id !== proof.session_id || parsed.generation !== proof.generation || parsed.revision !== operation.expected_revision + 1) return invalid();
      const parts = known(response.handoff, ['issue', 'comments']);
      const handed = issue(parts.issue);
      if (handed.id !== proof.issue_id || !Array.isArray(parts.comments) || parts.comments.length !== (operation.summary === undefined ? 1 : 2)) return invalid();
      const comments = parts.comments.map(comment);
      if (comments.some(comment => comment.issue_id !== proof.issue_id)) return invalid();
      const warnings = landOrderWarnings(response.land_order_warnings, handed.id);
      const output = { claim_receipt: { ...parsed, outcome: 'released' as const, released_at: parsed.released_at }, handoff: { issue: handed, comments } };
      return warnings === undefined ? output : { ...output, land_order_warnings: warnings };
    }
    case 'land_order_add': case 'land_order_remove': {
      const row = known(known(value, ['land_order_receipt']).land_order_receipt, ['later_id', 'earlier_id', 'revision', 'outcome']);
      if (row.later_id !== operation.later_id || row.earlier_id !== operation.earlier_id || row.revision !== operation.expected_revision + 1) return invalid();
      const outcome = operation.op === 'land_order_add'
        ? (row.outcome === 'added' || row.outcome === 'already_present' ? row.outcome : invalid())
        : (row.outcome === 'removed' || row.outcome === 'already_absent' ? row.outcome : invalid());
      return { land_order_receipt: { later_id: operation.later_id, earlier_id: operation.earlier_id, revision: operation.expected_revision + 1, outcome } };
    }
    case 'land_order_list': return landOrder(value, operation.issue_id);
    case 'resource_add': case 'resource_update': {
      const row = known(known(value, ['resource_receipt']).resource_receipt, ['issue_id', 'seq', 'revision', 'outcome']);
      const seq = count(row.seq, 1);
      if (row.issue_id !== operation.issue_id || row.revision !== operation.expected_revision + 1 || (operation.op === 'resource_update' && seq !== operation.seq)
        || row.outcome !== (operation.op === 'resource_add' ? 'added' : 'updated')) return invalid();
      return { resource_receipt: { issue_id: operation.issue_id, seq, revision: operation.expected_revision + 1, outcome: operation.op === 'resource_add' ? 'added' : 'updated' } };
    }
    case 'resource_list': return resourceList(value, operation.issue_id);
    case 'resource_live': {
      const row = known(value, ['entries', 'next_cursor']);
      if (!Array.isArray(row.entries) || row.entries.length > operation.limit) return invalid();
      let previous = operation.after === undefined ? '' : issueSortKey(operation.after);
      const entries = row.entries.map(value => {
        const entry = known(value, ['issue', 'resources']);
        const current = neighbor(entry.issue); const sort = issueSortKey(current.id);
        if (sort <= previous || (operation.project !== undefined && current.project !== operation.project)) return invalid();
        previous = sort;
        const resources = resourceEntries(entry.resources, current.id);
        if (resources.length === 0 || resources.some(resource => resource.state === 'verified_deleted')) return invalid();
        return { issue: current, resources };
      });
      const next_cursor = row.next_cursor === null ? null : parseIssueId(row.next_cursor);
      if (next_cursor !== null && (entries.length !== operation.limit || next_cursor !== entries.at(-1)?.issue.id)) return invalid();
      return { entries, next_cursor };
    }
    case 'item_add': case 'item_resolve': {
      const row = known(value, ['id', 'item', 'items'], operation.op === 'item_add' ? ['wait_from'] : []);
      const current = item(row.item); const all = items(row.items);
      if (row.id !== operation.id || !all.some(entry => JSON.stringify(entry) === JSON.stringify(current))) return invalid();
      if (operation.op === 'item_resolve') {
        const answered = operation.to !== 'answered' || current.answer === operation.answer;
        return current.n === operation.n && current.state === operation.to && answered ? { id: operation.id, item: current, items: all } : invalid();
      }
      if (current.kind !== operation.kind || current.text !== operation.text) return invalid();
      if (!Object.hasOwn(row, 'wait_from')) return invalid();
      const position = known(row.wait_from, ['incarnation', 'since']);
      return { id: operation.id, item: current, items: all, wait_from: { incarnation: parseIncarnation(position.incarnation), since: count(position.since, 0) } };
    }
    case 'my_task_add': {
      const row = known(value, ['saved_to', 'task']);
      const task = myTask(row.task);
      if (task.title !== operation.title) return invalid();
      return { saved_to: words(row.saved_to), task };
    }
    case 'my_task_list': {
      const row = known(value, ['saved_to', 'tasks', 'more']);
      if (!Array.isArray(row.tasks) || typeof row.more !== 'boolean') return invalid();
      const tasks = row.tasks.map(myTask);
      if (tasks.some(task => task.status !== operation.status)) return invalid();
      return { saved_to: words(row.saved_to), tasks, more: row.more };
    }
    case 'projects': {
      const row = known(value, ['projects'], ['moves']);
      if (!Array.isArray(row.projects)) return invalid();
      const projects = row.projects.map(entry => {
        const project = known(entry, ['project', 'issues', 'memories']);
        if (typeof project.project !== 'string' || project.project.length === 0) return invalid();
        return { project: project.project, issues: count(project.issues, 0), memories: count(project.memories, 0) };
      });
      if (projects.some((entry, index) => index > 0 && (projects[index - 1]?.project ?? '') >= entry.project)) return invalid();
      // An older Worker keeps no moved names and sends no moves.
      const moves = row.moves === undefined ? [] : Array.isArray(row.moves) ? row.moves.map(entry => {
        const move = known(entry, ['project', 'moved_to']);
        if (typeof move.project !== 'string' || move.project.length === 0 || typeof move.moved_to !== 'string' || move.moved_to.length === 0) return invalid();
        return { project: move.project, moved_to: move.moved_to };
      }) : invalid();
      return { projects, moves };
    }
    case 'project_rename': {
      const renamed = known(known(value, ['renamed']).renamed, ['from', 'to', 'issues', 'memories'], ['keys']);
      // A Worker that follows a moved name renames the project the name leads to, and says so in project_moved.
      if (typeof renamed.from !== 'string' || renamed.from.length === 0 || renamed.to !== operation.to) return invalid();
      const keys = renamed.keys === undefined ? undefined : Array.isArray(renamed.keys) ? renamed.keys.map(entry => {
        const key = known(entry, ['from', 'to']);
        return { from: parseIssueId(key.from), to: parseIssueId(key.to) };
      }) : invalid();
      if ((operation.prefix === undefined) !== (keys === undefined)) return invalid();
      return { renamed: { from: renamed.from, to: operation.to, issues: count(renamed.issues, 0), memories: count(renamed.memories, 0), ...(keys === undefined ? {} : { keys }) } };
    }
    case 'role_put': return { role: roleRecord(known(value, ['role']).role, operation) };
    case 'role_show': {
      const row = known(value, ['role', 'holder', 'history', 'next_cursor', 'owned', 'owned_more']);
      const role = roleRecord(row.role, operation);
      const holder = row.holder === null ? null : holdRecord(row.holder);
      const history = holds(row.history);
      if (holder !== null && (holder.ended_at !== null || history[0]?.hold_id !== holder.hold_id)) return invalid();
      if (history.some(hold => hold.project !== role.project || hold.slug !== role.slug)) return invalid();
      if (history.some((hold, index) => index > 0 && (history[index - 1]?.started_at ?? '') < hold.started_at)) return invalid();
      // The cursor is the oldest hold of the page, so a further page follows it.
      const next_cursor = row.next_cursor === null ? null : parseRequestId(row.next_cursor);
      if (next_cursor !== null && next_cursor !== history.at(-1)?.hold_id) return invalid();
      return { role, holder, history, next_cursor, owned: ownedIssues(row.owned), owned_more: count(row.owned_more, 0) };
    }
    case 'role_list': {
      const summary = known(known(value, ['team']).team, ['project', 'observed_at', 'attention', 'roles', 'more']);
      const attention = known(summary.attention, ['unheld', 'stopped', 'errored', 'quiet', 'waiting']);
      if (summary.project !== operation.project || typeof summary.more !== 'boolean') return invalid();
      const roles = teamRows(summary.roles);
      if (roles.some((row, index) => index > 0 && teamStates.indexOf((roles[index - 1] ?? row).state) > teamStates.indexOf(row.state))) return invalid();
      return { team: { project: summary.project, observed_at: count(summary.observed_at, 0),
        attention: { unheld: count(attention.unheld, 0), stopped: count(attention.stopped, 0), errored: count(attention.errored, 0), quiet: count(attention.quiet, 0), waiting: count(attention.waiting, 0) },
        roles, more: summary.more } };
    }
    case 'role_hold': case 'role_report': case 'role_leave': {
      const hold = holdRecord(known(value, ['hold']).hold);
      const asked = operation.op === 'role_hold' ? { project: operation.project, slug: operation.slug, session: operation.session_id } : { project: operation.hold_proof.project, slug: operation.hold_proof.slug, session: operation.hold_proof.session_id };
      if (hold.project !== asked.project || hold.slug !== asked.slug || hold.session_id !== asked.session) return invalid();
      if ((operation.op === 'role_leave') !== (hold.ended_at !== null)) return invalid();
      if (operation.op === 'role_report' && (hold.report === null || hold.report.kind !== operation.kind || hold.report.text !== operation.text)) return invalid();
      return { hold };
    }
    case 'team_context': case 'team_start': case 'team_update': case 'team_ask': case 'team_handoff': case 'team_done': {
      const row = object(value);
      if (operation.op === 'team_context') {
        const tc = object(row.team_context);
        if (tc.project !== operation.project) return invalid();
      }
      if (operation.op === 'team_start' && typeof row.started !== 'string') return invalid();
      if (operation.op === 'team_update' && row.work_id !== operation.work_id) return invalid();
      if ((operation.op === 'team_ask' || operation.op === 'team_handoff') && !object(row.request)) return invalid();
      if (operation.op === 'team_done' && typeof row.completed !== 'string') return invalid();
      return row as OperationResult;
    }
    case 'create': case 'update': case 'close': case 'reopen': return { issue: issue(known(value, ['issue']).issue) };
    default: { const exhaustive: never = operation; return exhaustive; }
  }
}
function errorDetails(operation: Operation, code: string, value: unknown): unknown {
  if (value === undefined) return undefined;
  // A team refusal names the holder, the state, or the next candidates, and its shape follows the refusal, so it passes through as an object.
  if (operation.op.startsWith('team_')) return object(value);
  switch (code) {
    case 'claim_conflict': {
      if (operation.op !== 'claim_acquire' && operation.op !== 'claim_renew' && operation.op !== 'claim_report' && operation.op !== 'claim_release') return invalid();
      const current = claimInspection(known(value, ['current']).current);
      if (current.issue_id !== (operation.op === 'claim_acquire' ? operation.issue_id : operation.claim_proof.issue_id)) return invalid();
      return { current };
    }
    case 'claim_required': {
      // The agent gate names only the issue; a missing ownership proof returns the current issue.
      if (object(value).id !== undefined) {
        const target = operation.op === 'dependency_add' || operation.op === 'dependency_remove' ? operation.dependent_id
          : operation.op === 'land_order_add' || operation.op === 'land_order_remove' ? operation.later_id
          : operation.op === 'resource_add' || operation.op === 'resource_update' ? operation.issue_id
          : operation.op === 'update' || operation.op === 'close' || operation.op === 'reopen' || operation.op === 'comment' || operation.op === 'comment_edit' ? operation.id : invalid();
        if (known(value, ['id']).id !== target) return invalid();
        return { id: target };
      }
      if (operation.op !== 'update' && operation.op !== 'close' && operation.op !== 'reopen') return invalid();
      const current = issue(known(value, ['issue']).issue); if (current.id !== operation.id) return invalid();
      return { issue: current };
    }
    case 'incarnation_mismatch': case 'cursor_expired': {
      if (operation.op !== 'changes' && operation.op !== 'wait') return invalid();
      const row = known(value, ['incarnation', 'next_since']);
      const incarnation = parseIncarnation(row.incarnation); const next_since = count(row.next_since, 0);
      if (code === 'incarnation_mismatch' ? operation.incarnation === undefined || incarnation === operation.incarnation
        : (operation.incarnation !== undefined && incarnation !== operation.incarnation) || next_since <= operation.since) return invalid();
      return { incarnation, next_since };
    }
    case 'not_ready': {
      if (operation.op !== 'claim_acquire' || known(value, ['id']).id !== operation.issue_id) return invalid();
      return { id: operation.issue_id };
    }
    case 'dependency_conflict': {
      if (operation.op !== 'dependency_add' && operation.op !== 'dependency_remove') return invalid();
      const row = known(value, ['expected_revision', 'current']);
      if (row.expected_revision !== operation.expected_revision) return invalid();
      const current = basicResult({ op: 'dependency_list', dependent_id: operation.dependent_id, limit: 50 }, row.current);
      if (!('revision' in current) || current.revision === operation.expected_revision) return invalid();
      return { expected_revision: operation.expected_revision, current };
    }
    case 'dependency_version_exhausted': {
      const row = known(value, ['dependent_id']);
      if ((operation.op !== 'dependency_add' && operation.op !== 'dependency_remove') || row.dependent_id !== operation.dependent_id || operation.expected_revision !== Number.MAX_SAFE_INTEGER) return invalid();
      return { dependent_id: operation.dependent_id };
    }
    case 'land_order_conflict': {
      if (operation.op !== 'land_order_add' && operation.op !== 'land_order_remove') return invalid();
      const row = known(value, ['expected_revision', 'current']);
      const current = landOrder(row.current, operation.later_id);
      if (row.expected_revision !== operation.expected_revision || current.revision === operation.expected_revision) return invalid();
      return { expected_revision: operation.expected_revision, current };
    }
    case 'land_order_version_exhausted': {
      const row = known(value, ['later_id']);
      if ((operation.op !== 'land_order_add' && operation.op !== 'land_order_remove') || row.later_id !== operation.later_id || operation.expected_revision !== Number.MAX_SAFE_INTEGER) return invalid();
      return { later_id: operation.later_id };
    }
    case 'resource_conflict': {
      if (operation.op !== 'resource_add' && operation.op !== 'resource_update') return invalid();
      const row = known(value, ['expected_revision', 'current']);
      const current = resourceList(row.current, operation.issue_id);
      if (row.expected_revision !== operation.expected_revision || current.revision === operation.expected_revision) return invalid();
      return { expected_revision: operation.expected_revision, current };
    }
    case 'resource_version_exhausted': {
      const row = known(value, ['issue_id']);
      if ((operation.op !== 'resource_add' && operation.op !== 'resource_update') || row.issue_id !== operation.issue_id || operation.expected_revision !== Number.MAX_SAFE_INTEGER) return invalid();
      return { issue_id: operation.issue_id };
    }
    case 'resource_mark_rejected': {
      if (operation.op !== 'resource_update') return invalid();
      const [resource] = resourceEntries([known(value, ['resource']).resource], operation.issue_id);
      if (resource?.seq !== operation.seq) return invalid();
      return { resource };
    }
    case 'dependency_blocked': return { issue: issue(known(value, ['issue']).issue) };
    case 'memory_not_found': case 'memory_deleted': {
      const row = known(value, ['id', 'project']);
      if (!operation.op.startsWith('memory_') || !('project' in operation) || row.project !== operation.project
        || ('id' in operation && row.id !== operation.id)) return invalid();
      return { id: parseMemoryId(row.id), project: row.project };
    }
    case 'memory_conflict': {
      const row = known(value, ['memory', 'expected']);
      const current = memory(row.memory);
      if ((operation.op !== 'memory_update' && operation.op !== 'memory_delete') || row.expected !== operation.expected
        || current.project !== operation.project || current.id !== operation.id || current.version === operation.expected) return invalid();
      return { memory: current, expected: row.expected };
    }
    case 'memory_version_exhausted': {
      const current = memory(known(value, ['memory']).memory);
      if (operation.op !== 'memory_update' || current.project !== operation.project || current.id !== operation.id
        || current.version !== Number.MAX_SAFE_INTEGER || current.version !== operation.expected) return invalid();
      return { memory: current };
    }
    case 'comment_not_found': case 'comment_author_required': {
      const row = known(value, ['id', 'comment_id']);
      const named = operation.op === 'comment_edit' || (code === 'comment_not_found' && (operation.op === 'star' || operation.op === 'unstar')) ? operation : invalid();
      if (row.id !== named.id || row.comment_id !== named.comment_id) return invalid();
      return { id: named.id, comment_id: named.comment_id };
    }
    case 'reply_target_not_found': {
      const row = known(value, ['id', 'reply_to']);
      if ((operation.op !== 'comment' && operation.op !== 'post') || operation.reply_to === undefined || row.reply_to !== operation.reply_to) return invalid();
      if (operation.op === 'post') return { id: parseIssueId(row.id), reply_to: operation.reply_to };
      if (row.id !== operation.id) return invalid();
      return { id: operation.id, reply_to: operation.reply_to };
    }
    case 'star_owner_required': {
      // Only a shared persona reaches another actor's star, so the starrer is the handle the caller named.
      const row = known(value, ['id', 'comment_id', 'starrer']);
      if (operation.op !== 'unstar' || operation.handle === undefined || row.id !== operation.id || row.comment_id !== operation.comment_id || row.starrer !== operation.handle) return invalid();
      return { id: operation.id, comment_id: operation.comment_id, starrer: operation.handle };
    }
    case 'comment_conflict': {
      const row = known(value, ['comment', 'expected']);
      const current = editedComment(row.comment, operation);
      if (operation.op !== 'comment_edit' || row.expected !== operation.expected || current.version === operation.expected) return invalid();
      return { comment: current, expected: operation.expected };
    }
    case 'comment_version_exhausted': {
      const current = editedComment(known(value, ['comment']).comment, operation);
      if (operation.op !== 'comment_edit' || current.version !== Number.MAX_SAFE_INTEGER || current.version !== operation.expected) return invalid();
      return { comment: current };
    }
    case 'not_found': {
      // A post names the project it found no issue in, because the caller never named an issue.
      // An older Worker names no candidates, so a missing did_you_mean reads as none.
      if (operation.op === 'post') {
        const row = known(value, ['project'], ['did_you_mean']);
        const candidates = row.did_you_mean ?? [];
        if (row.project !== operation.project || !Array.isArray(candidates) || candidates.length > 5
          || candidates.some(candidate => typeof candidate !== 'string' || candidate.length === 0 || candidate === operation.project)) return invalid();
        return { project: operation.project, did_you_mean: candidates as string[] };
      }
      return { id: parseIssueId(known(value, ['id']).id) };
    }
    case 'epic_has_children': return { issue: issue(known(value, ['issue']).issue) };
    case 'items_open': {
      const row = known(value, ['id', 'open_items']);
      const target = operation.op === 'claim_handoff' ? operation.claim_proof.issue_id : operation.op === 'close' || operation.op === 'update' ? operation.id : invalid();
      if (row.id !== target || !Array.isArray(row.open_items)) return invalid();
      return { id: target, open_items: row.open_items.map(entry => {
        const open = known(entry, ['n', 'kind', 'text']);
        return { n: count(open.n, 1), kind: itemKinds.find(kind => kind === open.kind) ?? invalid(), text: itemText(open.text) };
      }) };
    }
    case 'item_not_found': case 'item_actor_refused': case 'item_conflict': {
      if (operation.op !== 'item_resolve') return invalid();
      const row = known(value, ['id', 'n'], code === 'item_conflict' ? ['item'] : []);
      if (row.id !== operation.id || row.n !== operation.n) return invalid();
      if (code !== 'item_conflict') return { id: operation.id, n: operation.n };
      const current = item(row.item);
      return current.n === operation.n ? { id: operation.id, n: operation.n, item: current } : invalid();
    }
    case 'version_exhausted': {
      const row = known(value, ['issue', 'field']);
      if (!fields.some(field => field === row.field)) return invalid();
      return { issue: issue(row.issue), field: row.field };
    }
    case 'conflict': {
      const row = known(value, ['issue', 'fields']);
      const currentIssue = issue(row.issue);
      if (!Array.isArray(row.fields) || row.fields.length > fields.length) return invalid();
      return { issue: currentIssue, fields: row.fields.map(entry => {
        const conflict = known(entry, ['field', 'expected', 'actual', 'current']);
        const field = fields.find(field => field === conflict.field);
        if (field === undefined || !Number.isSafeInteger(conflict.expected) || Number(conflict.expected) < 1
          || conflict.actual !== currentIssue.versions[field] || JSON.stringify(conflict.current) !== JSON.stringify(currentIssue[field])) return invalid();
        return { field, expected: conflict.expected, actual: conflict.actual, current: currentIssue[field] };
      }) };
    }
    default: return invalid();
  }
}
async function readResponse(response: Response, signal: AbortSignal): Promise<unknown> {
  if (response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json') return invalid();
  const length = response.headers.get('content-length');
  if (length !== null && (!/^\d+$/.test(length) || Number(length) > responseLimit)) return invalid();
  if (!response.body) return invalid();
  const reader = response.body.getReader();
  const abort = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener('abort', abort, { once: true });
  if (signal.aborted) abort();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      signal.throwIfAborted();
      if (done) break;
      total += value.byteLength;
      if (total > responseLimit) { void reader.cancel().catch(() => {}); return invalid(); }
      chunks.push(value);
    }
  } finally { signal.removeEventListener('abort', abort); reader.releaseLock(); }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  signal.throwIfAborted();
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
}

// The 503 codes a Worker may send, with the client's own guidance, so no server text reaches the terminal.
const unavailable = {
  invalid_access_configuration: 'Cloud Access is misconfigured. Check the Worker Access configuration.',
  jwks_unavailable: 'Cloud signing keys are temporarily unavailable. Retry later with the same request ID when one was returned.',
  storage_limit_reached: 'The cloud database reached its daily Cloudflare limit. Retry after 00:00 UTC with the same request ID when one was returned.',
} as const;

export async function executeCloudOperation(input: {
  origin: string; operation: Operation; authorize: () => Promise<string>; fetch?: typeof fetch;
}): Promise<OperationResult> {
  let origin: URL;
  try { origin = new URL(input.origin); } catch { throw new PolylinedbError('invalid_configuration', 'Cloud origin must be an HTTPS origin.'); }
  if (origin.protocol !== 'https:' || origin.username || origin.password || origin.search || origin.hash || origin.pathname !== '/') {
    throw new PolylinedbError('invalid_configuration', 'Cloud origin must be an HTTPS origin.');
  }
  const token = await input.authorize();
  if (!token || /[\r\n]/.test(token)) throw new PolylinedbError('auth_required', 'Run auth login for this cloud connection.', 401);
  const controller = new AbortController();
  const waitBudget = input.operation.op === 'wait' ? Math.min(input.operation.timeout * 1000 + 5_000, 2_147_483_647) : timeoutMs;
  const timer = setTimeout(() => controller.abort(), Math.max(timeoutMs, waitBudget));
  let response: Response | undefined;
  let retried = false;
  try {
    response = await (input.fetch ?? globalThis.fetch)(new URL('/v1/operations', origin), {
      method: 'POST', redirect: 'error', signal: controller.signal,
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json', 'polylinedb-issue-fields': 'closure, items, discovered' },
      body: JSON.stringify(input.operation),
    });
    if (response.status === 401) throw new PolylinedbError('auth_required', 'Run auth login for this cloud connection.', 401);
    if (response.status === 403) {
      // Access itself answers 403 without this envelope, so only the Worker's read-only rejection keeps its code.
      let readOnly = false;
      let notAuthor: unknown;
      let notOwner: unknown;
      let itemRefused: unknown;
      try {
        const error = known(known(await readResponse(response, controller.signal), ['error']).error, ['code', 'message', 'details']);
        readOnly = error.code === 'read_only_actor' && known(error.details, ['op']).op === input.operation.op;
        if (error.code === 'comment_author_required') notAuthor = errorDetails(input.operation, error.code, error.details);
        if (error.code === 'star_owner_required') notOwner = errorDetails(input.operation, error.code, error.details);
        if (error.code === 'item_actor_refused') itemRefused = errorDetails(input.operation, error.code, error.details);
      } catch { controller.signal.throwIfAborted(); }
      if (readOnly) throw new PolylinedbError('read_only_actor', 'This cloud actor can only read.', 403, { op: input.operation.op });
      if (notAuthor !== undefined) throw new PolylinedbError('comment_author_required', 'Only the author of a comment can edit it.', 403, notAuthor);
      if (notOwner !== undefined) throw new PolylinedbError('star_owner_required', 'Only the actor that gave a star can remove it.', 403, notOwner);
      if (itemRefused !== undefined) throw new PolylinedbError('item_actor_refused', 'This actor cannot make that move on the item. An agent cannot answer an ask or waive a check, and the actor that asked answers its own ask only on the /ui page.', 403, itemRefused);
      throw new PolylinedbError('denied', 'Cloud access was denied.', 403);
    }
    let value: unknown;
    try { value = await readResponse(response, controller.signal); } catch { controller.signal.throwIfAborted(); return invalid(); }
    if (response.status !== 200) {
      if (response.status === 503) {
        const error = known(known(value, ['error']).error, ['code', 'message']);
        if (typeof error.code !== 'string' || !Object.hasOwn(unavailable, error.code) || typeof error.message !== 'string' || error.message.length > 4096) return invalid();
        throw new PolylinedbError(error.code, unavailable[error.code as keyof typeof unavailable], 503);
      }
      if (![400, 404, 409].includes(response.status)) return invalid();
      const error = known(known(value, ['error']).error, ['code', 'message'], ['details']);
      if (typeof error.code !== 'string'
        || !/^[a-z][a-z0-9_]{0,63}$/.test(error.code) || error.code === 'invalid_access_configuration' || error.code === 'jwks_unavailable' || typeof error.message !== 'string' || error.message.length > 4096) return invalid();
      let details: unknown;
      try { details = errorDetails(input.operation, error.code, error.details); } catch { return invalid(); }
      if (response.status === 400 && error.code === 'invalid_input' && input.operation.op === 'search' && input.operation.with_matches === true && /\bwith_matches\b/.test(error.message)) {
        // A Worker released before search matches names the unknown field only in this message. Its page without matches still answers the search.
        const { with_matches: _, ...plain } = input.operation;
        retried = true;
        return await executeCloudOperation({ ...input, operation: plain });
      }
      if (response.status === 400 && error.code === 'invalid_input' && (input.operation.op === 'show' || input.operation.op === 'list') && input.operation.with_land_order === true && /\bwith_land_order\b/.test(error.message)) {
        // A Worker released before land order names the unknown field only in this message. Its answer without land_order still answers the read.
        const { with_land_order: _, ...plain } = input.operation;
        retried = true;
        return await executeCloudOperation({ ...input, operation: plain });
      }
      if (response.status === 400 && error.code === 'invalid_input' && input.operation.op === 'claim_release' && input.operation.expired_noop === true && /\bexpired_noop\b/.test(error.message)) {
        // A Worker that does not know expired_noop rejects the field before any write, so the same request UUID is still unused.
        const { expired_noop: _, ...plain } = input.operation;
        retried = true;
        return await executeCloudOperation({ ...input, operation: plain });
      }
      if (response.status === 400 && error.code === 'invalid_input' && input.operation.op === 'list' && input.operation.claimed !== undefined && /\bclaimed\b/.test(error.message)) {
        throw new PolylinedbError('invalid_input', 'The cloud Worker does not support the claimed filter. Deploy a newer Worker to use it.', 400);
      }
      // Dropping resources_reason would let an older Worker close without recording why, so the client stops instead of retrying.
      if (response.status === 400 && error.code === 'invalid_input' && (input.operation.op === 'close' || input.operation.op === 'update') && input.operation.resources_reason !== undefined && /\bresources_reason\b/.test(error.message)) {
        throw new PolylinedbError('invalid_input', 'The cloud Worker does not support resources_reason. Deploy a newer Worker to use it.', 400);
      }
      if (response.status === 400 && error.code === 'invalid_input' && input.operation.op.startsWith('resource_') && /^op must be one of /.test(error.message) && !error.message.includes(input.operation.op)) {
        throw new PolylinedbError('invalid_input', 'The cloud Worker does not support resource operations. Deploy a newer Worker to use them.', 400);
      }
      if (response.status === 400 && error.code === 'invalid_input' && input.operation.op === 'comment_edit' && /^op must be one of /.test(error.message) && !error.message.includes(input.operation.op)) {
        throw new PolylinedbError('invalid_input', 'The cloud Worker does not support comment edits. Deploy a newer Worker to use them.', 400);
      }
      if (response.status === 400 && error.code === 'invalid_input' && (input.operation.op === 'star' || input.operation.op === 'unstar' || input.operation.op === 'posts') && /^op must be one of /.test(error.message) && !error.message.includes(input.operation.op)) {
        throw new PolylinedbError('invalid_input', 'The cloud Worker does not support posts and stars. Deploy a newer Worker to use them.', 400);
      }
      if (response.status === 400 && error.code === 'invalid_input' && input.operation.op === 'post' && /^op must be one of /.test(error.message) && !/\bpost\b/.test(error.message)) {
        throw new PolylinedbError('invalid_input', 'The cloud Worker does not support posting to a timeline. Deploy a newer Worker to use it.', 400);
      }
      if (response.status === 400 && error.code === 'invalid_input' && (input.operation.op === 'projects' || input.operation.op === 'project_rename') && /^op must be one of /.test(error.message) && !error.message.includes(input.operation.op)) {
        throw new PolylinedbError('invalid_input', 'The cloud Worker does not support listing or renaming projects. Deploy a newer Worker to use them.', 400);
      }
      if (response.status === 400 && error.code === 'invalid_input' && input.operation.op.startsWith('role_') && /^op must be one of /.test(error.message) && !error.message.includes(input.operation.op)) {
        throw new PolylinedbError('invalid_input', 'The cloud Worker does not support roles. Deploy a newer Worker to use them.', 400);
      }
      if (response.status === 400 && error.code === 'invalid_input' && input.operation.op.startsWith('team_') && /^op must be one of /.test(error.message) && !error.message.includes(input.operation.op)) {
        throw new PolylinedbError('invalid_input', 'The cloud Worker does not support team coordination operations. Deploy a newer Worker to use them.', 400);
      }
      if (response.status === 400 && error.code === 'invalid_input' && (input.operation.op === 'item_add' || input.operation.op === 'item_resolve') && /^op must be one of /.test(error.message) && !error.message.includes(input.operation.op)) {
        throw new PolylinedbError('invalid_input', 'The cloud Worker does not support asks and checks. Deploy a newer Worker to use them.', 400);
      }
      if (response.status === 400 && error.code === 'invalid_input' && (input.operation.op === 'changes' || input.operation.op === 'wait') && input.operation.kinds?.some(kind => kind === 'asked' || kind === 'answered')
        && /^kinds/.test(error.message) && !error.message.includes('answered')) {
        throw new PolylinedbError('invalid_input', 'The cloud Worker does not record asked or answered events. Deploy a newer Worker to filter by them.', 400);
      }
      if (response.status === 400 && error.code === 'invalid_input' && (input.operation.op === 'changes' || input.operation.op === 'wait') && input.operation.kinds?.includes('claim_reported')
        && /^kinds/.test(error.message) && !error.message.includes('claim_reported')) {
        throw new PolylinedbError('invalid_input', 'The cloud Worker does not record claim_reported events. Deploy a newer Worker to filter by them.', 400);
      }
      if (response.status === 400 && error.code === 'invalid_input' && input.operation.op === 'claim_report' && error.message === 'Unknown claim operation') {
        throw new PolylinedbError('invalid_input', 'The cloud Worker does not support claim reports. Deploy a newer Worker to use them.', 400);
      }
      if (response.status === 400 && error.code === 'invalid_input' && input.operation.op === 'create' && input.operation.discovered_from !== undefined && /^Unexpected fields?: /.test(error.message) && /\bdiscovered_from\b/.test(error.message)) {
        throw new PolylinedbError('invalid_input', 'The cloud Worker does not record where an issue was found. Deploy a newer Worker to use discovered_from.', 400);
      }
      if (response.status === 400 && error.code === 'invalid_input' && input.operation.op === 'comment' && /^Unexpected fields?: /.test(error.message) && /\b(handle|via|reply_to)\b/.test(error.message)) {
        throw new PolylinedbError('invalid_input', 'The cloud Worker does not support handle, via, or reply_to on comments. Deploy a newer Worker to use them.', 400);
      }
      if (response.status === 400 && error.code === 'invalid_input' && (input.operation.op === 'changes' || input.operation.op === 'wait') && input.operation.kinds?.some(kind => kind === 'starred' || kind === 'unstarred')
        && /^kinds/.test(error.message) && !error.message.includes('starred')) {
        throw new PolylinedbError('invalid_input', 'The cloud Worker does not record starred or unstarred events. Deploy a newer Worker to filter by them.', 400);
      }
      if (response.status === 400 && error.code === 'invalid_input' && input.operation.op === 'changes' && input.operation.head === true
        && /^Unexpected fields?: /.test(error.message) && /\bhead\b/.test(error.message)) {
        throw new PolylinedbError('invalid_input', 'The cloud Worker does not return the feed head on its own. Deploy a newer Worker to read it.', 400);
      }
      throw new PolylinedbError(error.code, 'The cloud rejected the operation.', response.status, details);
    }
    if (input.operation.op === 'show' && !Object.hasOwn(object(value), 'claim')) {
      // A Worker released before show returned `claim` omits it, and claim_show reads the same inspection, so a show result always has one.
      retried = true;
      const inspected = await executeCloudOperation({ ...input, operation: { op: 'claim_show', issue_id: input.operation.id } });
      if (!('claim' in inspected)) return invalid();
      value = { ...object(value), claim: inspected.claim };
    }
    try {
      const parsed = result(input.operation, value);
      if ('store' in parsed && (parsed.store.kind !== 'cloud' || parsed.store.url !== origin.origin)) return invalid();
      return parsed;
    } catch { return invalid(); }
  } catch (error) {
    // The retry is a whole request, so its errors reach the caller as a first request's would. An authorization failure keeps its code.
    if (retried) throw error;
    if (error instanceof PolylinedbError) {
      if ((input.operation.op === 'create' || input.operation.op === 'memory_create' || input.operation.op === 'dependency_add' || input.operation.op === 'dependency_remove' || input.operation.op === 'land_order_add' || input.operation.op === 'land_order_remove' || input.operation.op === 'resource_add' || input.operation.op === 'resource_update' || input.operation.op === 'claim_acquire' || input.operation.op === 'claim_renew' || input.operation.op === 'claim_report' || input.operation.op === 'claim_release' || input.operation.op === 'team_start' || input.operation.op === 'team_update' || input.operation.op === 'team_ask' || input.operation.op === 'team_handoff' || input.operation.op === 'team_done') && error.status >= 500) error.details = { request_id: input.operation.request_id };
      throw error;
    }
    const details = input.operation.op === 'create' || input.operation.op === 'memory_create' || input.operation.op === 'dependency_add' || input.operation.op === 'dependency_remove' || input.operation.op === 'land_order_add' || input.operation.op === 'land_order_remove' || input.operation.op === 'resource_add' || input.operation.op === 'resource_update' || input.operation.op === 'claim_acquire' || input.operation.op === 'claim_renew' || input.operation.op === 'claim_report' || input.operation.op === 'claim_release' || input.operation.op === 'team_start' || input.operation.op === 'team_update' || input.operation.op === 'team_ask' || input.operation.op === 'team_handoff' || input.operation.op === 'team_done' ? { request_id: input.operation.request_id } : undefined;
    throw new PolylinedbError('cloud_unavailable', 'The cloud operation did not return a valid result. Its outcome may be unknown.', 503, details);
  } finally {
    clearTimeout(timer);
    controller.abort();
    if (response?.body && !response.body.locked) void response.body.cancel().catch(() => {});
  }
}
