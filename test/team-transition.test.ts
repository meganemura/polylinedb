import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyTeamTarget,
  decideRequestTransition,
  effectiveRequestState,
  type ObservedTeamRequest,
  type RequestCaller,
} from '../src/transition/index.ts';

const baseAsk: ObservedTeamRequest = {
  id: 'pd-r1',
  kind: 'ask',
  state: 'open',
  from_role: 'builder',
  from_actor: 'local:builder-a',
  to_role: 'reviewer',
  accepted_by: null,
  accepted_session: null,
  expires_at: null,
};

const baseHandoff: ObservedTeamRequest = {
  ...baseAsk,
  id: 'pd-r2',
  kind: 'handoff',
};

const builderCaller: RequestCaller = {
  actor: { id: 'local:builder-a', kind: 'agent' },
  role: 'builder',
  session_id: '11111111-1111-4111-8111-111111111111',
};

const reviewerCaller: RequestCaller = {
  actor: { id: 'local:reviewer-a', kind: 'agent' },
  role: 'reviewer',
  session_id: '22222222-2222-4222-8222-222222222222',
};

const otherReviewerSession: RequestCaller = {
  actor: { id: 'local:reviewer-b', kind: 'agent' },
  role: 'reviewer',
  session_id: '33333333-3333-4333-8333-333333333333',
};

const humanOwner: RequestCaller = {
  actor: { id: 'local:owner', kind: 'human' },
  role: null,
  session_id: null,
};

describe('team target classification', () => {
  it('distinguishes requests, knowledge, work issues, and role slugs', () => {
    assert.equal(classifyTeamTarget('pd-r1'), 'request');
    assert.equal(classifyTeamTarget('demo-r42'), 'request');
    assert.equal(classifyTeamTarget('pd-k3'), 'knowledge');
    assert.equal(classifyTeamTarget('pd-1'), 'work_or_role');
    assert.equal(classifyTeamTarget('pd-12.4'), 'work');
    assert.equal(classifyTeamTarget('builder'), 'role');
    assert.equal(classifyTeamTarget('research-3'), 'work_or_role');
    assert.equal(classifyTeamTarget('INVALID'), 'invalid');
    assert.equal(classifyTeamTarget('pd-r0'), 'role');
  });
});

describe('team request state transitions', () => {
  it('allows recipient to accept and answer an ask request', () => {
    const acc = decideRequestTransition(baseAsk, 'accept', reviewerCaller, 100);
    assert.deepEqual(acc, { accepted: true, next_state: 'accepted', noop: false });

    const acceptedAsk: ObservedTeamRequest = {
      ...baseAsk,
      state: 'accepted',
      accepted_by: reviewerCaller.actor.id,
      accepted_session: reviewerCaller.session_id,
    };
    // Idempotent repeat by same session
    assert.deepEqual(decideRequestTransition(acceptedAsk, 'accept', reviewerCaller, 101), {
      accepted: true,
      next_state: 'accepted',
      noop: true,
    });
    // Competing session rejected
    assert.deepEqual(decideRequestTransition(acceptedAsk, 'accept', otherReviewerSession, 101), {
      accepted: false,
      reason: 'request_already_accepted',
    });
    // Answering succeeds for acceptor
    assert.deepEqual(decideRequestTransition(acceptedAsk, 'answer', reviewerCaller, 102), {
      accepted: true,
      next_state: 'answered',
      noop: false,
    });
  });

  it('rejects answering a handoff request and requires accept before complete', () => {
    assert.deepEqual(decideRequestTransition(baseHandoff, 'answer', reviewerCaller, 100), {
      accepted: false,
      reason: 'request_wrong_kind',
    });
    assert.deepEqual(decideRequestTransition(baseHandoff, 'complete', reviewerCaller, 100), {
      accepted: false,
      reason: 'request_not_accepted',
    });
  });

  it('allows sender to cancel open request but refuses cancel after acceptance', () => {
    assert.deepEqual(decideRequestTransition(baseHandoff, 'cancel', builderCaller, 100), {
      accepted: true,
      next_state: 'cancelled',
      noop: false,
    });
    assert.deepEqual(decideRequestTransition(baseHandoff, 'cancel', reviewerCaller, 100), {
      accepted: false,
      reason: 'request_forbidden',
    });
    const acceptedHandoff: ObservedTeamRequest = {
      ...baseHandoff,
      state: 'accepted',
      accepted_by: reviewerCaller.actor.id,
      accepted_session: reviewerCaller.session_id,
    };
    assert.deepEqual(decideRequestTransition(acceptedHandoff, 'cancel', builderCaller, 101), {
      accepted: false,
      reason: 'request_already_accepted',
    });
  });

  it('supports decline, return, and deadline expiry', () => {
    assert.deepEqual(decideRequestTransition(baseHandoff, 'decline', reviewerCaller, 100), {
      accepted: true,
      next_state: 'declined',
      noop: false,
    });
    const acceptedHandoff: ObservedTeamRequest = {
      ...baseHandoff,
      state: 'accepted',
      accepted_by: reviewerCaller.actor.id,
      accepted_session: reviewerCaller.session_id,
    };
    assert.deepEqual(decideRequestTransition(acceptedHandoff, 'return', reviewerCaller, 100), {
      accepted: true,
      next_state: 'returned',
      noop: false,
    });
    const expiring: ObservedTeamRequest = { ...baseHandoff, expires_at: 200 };
    assert.equal(effectiveRequestState(expiring, 200), 'expired');
    assert.deepEqual(decideRequestTransition(expiring, 'accept', reviewerCaller, 200), {
      accepted: false,
      reason: 'request_expired',
    });
    // Sender can still cancel expired request to tidy up
    assert.deepEqual(decideRequestTransition(expiring, 'cancel', builderCaller, 200), {
      accepted: true,
      next_state: 'cancelled',
      noop: false,
    });
  });

  it('never lets an agent accept a request addressed to another role, while human owner can intervene', () => {
    assert.deepEqual(decideRequestTransition(baseAsk, 'accept', builderCaller, 100), {
      accepted: false,
      reason: 'request_forbidden',
    });
    assert.deepEqual(decideRequestTransition(baseAsk, 'accept', humanOwner, 100), {
      accepted: true,
      next_state: 'accepted',
      noop: false,
    });
  });
});
