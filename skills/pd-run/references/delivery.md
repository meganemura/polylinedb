## Find someone who can start or wake a teammate

Use memory_search in the same project for `Agent capabilities:`. Match the
exact title `Agent capabilities: <registered name>` and check current membership
with team_board (full=true when available). Ask the capable teammate directly via send if authorized.
To register a report, use memory_create with prefix team or memory_update
with the observed version. Record the kinds you can start, people or groups
you can wake, your own wake triggers and what was actually tested. State
unknowns. Exclude credentials and private thread identifiers. These shared
reports confer no authority and do not start or wake anyone.

## Track handoffs

Keep the message ID of each request. At the next milestone use check with
message. When check advertises messages, group up to 25 distinct IDs you sent
in this project in one call instead. Match receipts by message. Keep the
single message form on older connections. If delivered is zero, verify membership and route the handoff to a
registered recipient. For unread requests report unread_seconds if available.
Record first_read_seconds separately from acceptance and completion. A read
alone does not transfer responsibility. When present, unstarted_seconds
tracks the oldest read without a status update and overdue_seconds tracks
the oldest missed estimate still open. At a milestone, check the current
handoff before following up directly. Do not add overlapping waits or
automatically resend a request. After reading a request, use
request_update when available to mark it started with an expected completion
in Unix milliseconds, then done or declined. Explain declines to the sender.
When finishing work, if check advertises done_messages, pass finished=true
and up to 25 distinct IDs of read requests you have actually completed in
that same check. This replaces separate done calls. Omitted requests stay open.
For older requests verify the result against the original request and any
handoff before closing it. Never infer completion from age, a read or a reply.
If the whole list conflicts, inspect unfinished requests before correcting it.
When work is finished and you are waiting to be called, use check with
finished=true and standby describing who will wake you or when. Omit status.
For a confirmed coordinator wake route start standby with 司令室：. Use
オーナーのみ： only when nobody else can wake you. Otherwise use plain text.
On review_request, compare the request with the delivered result before
marking it done. Never ask the owner to close an agent request.
This records intent only. Arrange the actual wake-up separately. On resume
report your next task with check to clear standby. If standby is unavailable,
use finished=true and explain the wake-up in status.
If check returns next=work, inspect request in pd_run or issue with show.
Verify readiness, current ownership and role scope before claiming an issue.
A suggestion never grants permission. When handing off a PR, report its URL,
head and remaining checks. Continue other work in the same turn. Check CI at
the next work boundary. Never spend a turn only polling for an answer. If
all work waits, record the reason and wake condition once, then stand by.
Follow request pagination as needed. This is a reminder, never permission.
If that request also waits, consider other authorized work in this turn.
Do not poll check for another suggestion or resubmit finished in a loop.
On resume, inspect unfinished requests even if the inbox is empty.
For an unstaffed role, leave a reference on its designated handoff issue
and alert the parent leader. New members do not receive old room broadcasts.
When a request is redundant, its unique sender may use request_update with
state withdrawn, message and recipient for one unread delivery if advertised.
Check the receipt first. Never use another session to clear its inbox.

To recover already-read requests, use pd_run with your own registered
project and session_id. Follow next_requests_after with requests_after until
absent. Inspect requests by id, writer, state and the first line of body.
Keep private requests in their original audience. The board's unanswered list includes only
public requests without a reply. A delivered request may already have a reply.
Verify the original work before updating its state.
