// Pure state transitions, target classification, and authorization checks for team coordination.
// Storage, SQL, and transport stay outside this module so local SQLite and cloud D1 share exact rules.
import type { Actor } from './agent-gate.ts';

export const teamRequestKinds = ['ask', 'handoff'] as const;
export type TeamRequestKind = typeof teamRequestKinds[number];

export const teamRequestStates = ['open', 'accepted', 'answered', 'completed', 'declined', 'cancelled', 'returned', 'expired'] as const;
export type TeamRequestState = typeof teamRequestStates[number];

export const terminalRequestStates = ['answered', 'completed', 'declined', 'cancelled', 'returned', 'expired'] as const satisfies readonly TeamRequestState[];
export type TerminalRequestState = typeof terminalRequestStates[number];

export const teamKnowledgeKinds = ['decision', 'counterexample', 'repro', 'evidence', 'unresolved'] as const;
export type TeamKnowledgeKind = typeof teamKnowledgeKinds[number];

export const teamKnowledgeStates = ['active', 'superseded', 'retracted'] as const;
export type TeamKnowledgeState = typeof teamKnowledgeStates[number];

export const teamNotificationKinds = [
  'request_created',
  'request_accepted',
  'request_answered',
  'request_declined',
  'request_cancelled',
  'request_returned',
  'handoff_offered',
  'handoff_accepted',
  'work_done',
  'work_blocked',
  'knowledge_retracted',
] as const;
export type TeamNotificationKind = typeof teamNotificationKinds[number];

export type TeamTargetKind = 'request' | 'knowledge' | 'work' | 'role' | 'work_or_role' | 'invalid';

const requestIdPattern = /^[a-z][a-z0-9]{0,15}-r[1-9][0-9]*$/;
const knowledgeIdPattern = /^[a-z][a-z0-9]{0,15}-k[1-9][0-9]*$/;
const issueIdPattern = /^[a-z][a-z0-9]{0,15}-[1-9][0-9]*(?:\.[1-9][0-9]*){0,7}$/;
const roleSlugPattern = /^[a-z][a-z0-9-]{0,31}$/;

/**
 * Classifies a target string syntactically. Values like `research-3` match both issue IDs and role slugs,
 * so the store resolves `work_or_role` against existing issues and roles within the selected project.
 */
export function classifyTeamTarget(value: string): TeamTargetKind {
  if (requestIdPattern.test(value)) return 'request';
  if (knowledgeIdPattern.test(value)) return 'knowledge';
  const isIssue = issueIdPattern.test(value);
  const isRole = roleSlugPattern.test(value);
  if (isIssue && isRole) return 'work_or_role';
  if (isIssue) return 'work';
  if (isRole) return 'role';
  return 'invalid';
}

export function isTerminalRequestState(state: TeamRequestState): boolean {
  return (terminalRequestStates as readonly string[]).includes(state);
}

export type ObservedTeamRequest = {
  id: string;
  kind: TeamRequestKind;
  state: TeamRequestState;
  from_role: string | null;
  from_actor: string;
  to_role: string;
  accepted_by: string | null;
  accepted_session: string | null;
  expires_at: number | null;
};

export type RequestAction = 'accept' | 'answer' | 'complete' | 'decline' | 'cancel' | 'return';

export type RequestCaller = {
  actor: Actor;
  role: string | null;
  session_id: string | null;
};

export type RequestRejection =
  | 'request_expired'
  | 'request_closed'
  | 'request_already_accepted'
  | 'request_not_accepted'
  | 'request_wrong_kind'
  | 'request_forbidden';

export type RequestTransitionDecision =
  | { accepted: true; next_state: TeamRequestState; noop: boolean }
  | { accepted: false; reason: RequestRejection };

function isRecipient(request: ObservedTeamRequest, caller: RequestCaller): boolean {
  if (caller.role !== null && caller.role === request.to_role) return true;
  if (request.to_role === 'owner' && caller.actor.kind === 'human') return true;
  return false;
}

function isSender(request: ObservedTeamRequest, caller: RequestCaller): boolean {
  if (caller.actor.id === request.from_actor) return true;
  if (caller.role !== null && request.from_role !== null && caller.role === request.from_role) return true;
  return false;
}

function isCurrentAcceptor(request: ObservedTeamRequest, caller: RequestCaller): boolean {
  if (request.accepted_by !== caller.actor.id) return false;
  if (request.accepted_session !== null && caller.session_id !== null && request.accepted_session !== caller.session_id) return false;
  return true;
}

/**
 * Who may resolve an accepted request. The session that accepted a question can stop for good, so any holder of the addressed role
 * may resolve it, as it could before the acceptance. An accepted handoff moved a lease, so only its acceptor resolves it; a
 * replacement starts the work itself once that lease ends.
 */
function mayResolveAccepted(request: ObservedTeamRequest, caller: RequestCaller): boolean {
  return isCurrentAcceptor(request, caller) || (request.kind === 'ask' && isRecipient(request, caller)) || caller.actor.kind === 'human';
}

export function effectiveRequestState(request: ObservedTeamRequest, now: number): TeamRequestState {
  if (request.state === 'open' && request.expires_at !== null && request.expires_at <= now) return 'expired';
  return request.state;
}

export function decideRequestTransition(
  request: ObservedTeamRequest,
  action: RequestAction,
  caller: RequestCaller,
  now: number,
): RequestTransitionDecision {
  const current = effectiveRequestState(request, now);
  const human = caller.actor.kind === 'human';

  if (action === 'cancel') {
    if (current === 'cancelled') return { accepted: true, next_state: 'cancelled', noop: true };
    if (current === 'accepted') return { accepted: false, reason: 'request_already_accepted' };
    if (current !== 'open' && current !== 'expired') return { accepted: false, reason: 'request_closed' };
    if (!isSender(request, caller) && !human) return { accepted: false, reason: 'request_forbidden' };
    return { accepted: true, next_state: 'cancelled', noop: false };
  }

  if (current === 'expired') return { accepted: false, reason: 'request_expired' };

  if (action === 'accept') {
    if (current === 'accepted') {
      if (isCurrentAcceptor(request, caller)) return { accepted: true, next_state: 'accepted', noop: true };
      return { accepted: false, reason: 'request_already_accepted' };
    }
    if (current !== 'open') return { accepted: false, reason: 'request_closed' };
    if (!isRecipient(request, caller) && !human) return { accepted: false, reason: 'request_forbidden' };
    return { accepted: true, next_state: 'accepted', noop: false };
  }

  if (action === 'answer') {
    if (request.kind !== 'ask') return { accepted: false, reason: 'request_wrong_kind' };
    if (current === 'answered') return { accepted: false, reason: 'request_closed' };
    if (isTerminalRequestState(current)) return { accepted: false, reason: 'request_closed' };
    if (current === 'accepted') {
      if (!mayResolveAccepted(request, caller)) return { accepted: false, reason: 'request_already_accepted' };
      return { accepted: true, next_state: 'answered', noop: false };
    }
    if (!isRecipient(request, caller) && !human) return { accepted: false, reason: 'request_forbidden' };
    return { accepted: true, next_state: 'answered', noop: false };
  }

  if (action === 'complete') {
    if (request.kind !== 'handoff') return { accepted: false, reason: 'request_wrong_kind' };
    if (isTerminalRequestState(current)) return { accepted: false, reason: 'request_closed' };
    if (current !== 'accepted') return { accepted: false, reason: 'request_not_accepted' };
    if (!mayResolveAccepted(request, caller)) return { accepted: false, reason: 'request_forbidden' };
    return { accepted: true, next_state: 'completed', noop: false };
  }

  if (action === 'decline') {
    if (isTerminalRequestState(current)) return { accepted: false, reason: 'request_closed' };
    if (current === 'accepted') {
      if (!mayResolveAccepted(request, caller)) return { accepted: false, reason: 'request_already_accepted' };
      return { accepted: true, next_state: 'declined', noop: false };
    }
    if (!isRecipient(request, caller) && !human) return { accepted: false, reason: 'request_forbidden' };
    return { accepted: true, next_state: 'declined', noop: false };
  }

  // return
  if (isTerminalRequestState(current)) return { accepted: false, reason: 'request_closed' };
  if (current !== 'accepted') return { accepted: false, reason: 'request_not_accepted' };
  if (!mayResolveAccepted(request, caller)) return { accepted: false, reason: 'request_forbidden' };
  return { accepted: true, next_state: 'returned', noop: false };
}
