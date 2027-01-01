// Holds the usage text apart from the command module, so the bootstrap can print it on any runtime
// without loading storage or SQL modules.
export const overview = `polylinedb (polyline database) stores personal issues through local or cloud connections.
Usage: pd [OPTIONS] COMMAND [ARGS]

Inspect the selected store before writing
  pd context                 Show project defaults and current work
  pd actor                   Check who will act
  pd connection list         List configured stores

Find work
  pd ready                   Show work with prerequisites resolved
  pd show ID --human         Read one issue
  pd search QUERY            Find matching issues

Agents should claim work before editing. Use --actor-kind agent locally.
Output defaults to JSON. Run pd --help --all for all commands and options.
`;

export const help = `polylinedb (polyline database) stores personal issues through local or cloud connections.
Usage: pd [--connection NAME | --data-dir ABSOLUTE_PATH] [--actor IDENTITY] [--actor-kind human|agent] [--prefix PREFIX] COMMAND [OPTIONS]
Commands return JSON by default. --json is accepted before --. Help returns text.
Use --human for successful show, list, search, role show and role list reads. It conflicts with --json.
Human output stays plain on pipes. Color applies only to fixed headings on a TTY without NO_COLOR or TERM=dumb.
pd --version [--json] reports the installed package and running Node versions as JSON.
Use -- before a positional query that starts with a dash.
An option consumes its value, so --body --help stores the text --help.
Storage defaults to $XDG_DATA_HOME/polylinedb when XDG_DATA_HOME is absolute,
otherwise ~/.local/share/polylinedb. POLYLINEDB_DATA_DIR, POLYLINEDB_ACTOR, and POLYLINEDB_ACTOR_KIND are supported.
A local agent actor claims only issues labeled ready and writes only to issues it holds; the kind defaults to human.
Storage must be outside the working directory and its Git repository.

Commands:
  init
  init [--stealth] [--connection NAME] --tool NAME --project NAME [--actor IDENTITY] [--prefix PREFIX]
                                Store defaults in Git metadata; data stays outside the repository.
  connection add NAME --data-dir ABSOLUTE_PATH | --url HTTPS_ORIGIN
  connection list
  connection use NAME           Select a connection in existing repository defaults.
  connection default NAME       Select the user default connection.
  auth login                    Print the authorization URL to stderr and wait for approval.
  auth status                   Show locally stored cloud authentication status.
  auth logout                   Remove cloud credentials and report revocation.
  context [--project NAME] [--role SLUG] [--max-bytes 2048..65536] [--since-seq N]
                                [--after ID]
                                Show the selected store and defaults, plus bounded team context
                                (goals, role, team, active work, requests, knowledge, notifications, next).
  start TARGET [--project NAME] [--role SLUG] [--ttl 30..3600] [--replace --reason TEXT] [--ack-seq N]
                                Start a work issue (exclusive claim + in_progress), accept an ask or
                                handoff request (atomic ownership transfer), or hold a role.
  ask TO_ROLE --work ID --body TEXT [--project NAME] [--role SLUG] [--expires-in SEC] [--ack-seq N]
                                Record an addressed question once and notify TO_ROLE without closing work.
  handoff ID --to TO_ROLE --next TEXT [--summary TEXT] [--evidence TEXT] [--role SLUG] [--expires-in SEC]
                                Propose transferring work to TO_ROLE; ownership moves only when TO_ROLE runs start.
  done TARGET [--result TEXT] [--evidence TEXT] [--decline | --cancel | --return] [--reason TEXT] [--role SLUG]
                                Complete work (records evidence, closes issue, releases claim) or resolve a request.
  ui [--port 0..65535]          Serve /ui for a local store on 127.0.0.1 (default port 7330) until stopped;
                                print the Worker's /ui address (Board with rooms, Today otherwise).
  agent install HOST            Install a user-scope lifecycle hook.
  agent remove HOST             Remove the owned lifecycle hook.
  agent context HOST            Read hook input and return host context JSON.
  watch mark DIR [ISSUE_ID ...] [--add ID ...] [--remove ID ...]
                                Watch these issues in DIR/watch.json and take the feed as seen.
                                Run it again after each of your own writes. Without ids it keeps
                                the ones it holds; --add and --remove edit them.
  watch follow DIR              Print one report each time a watched issue changes, until stopped.
                                Start it once per session under a host's watcher tool.
  watch stop HOST DIR [--wait-minutes 0..120]
                                Read a host stop event and answer "keep going" when a watched
                                issue changed, otherwise allow the stop. For a host with no
                                watcher tool. It never fails the host.
  report --project NAME --from SECONDS --until SECONDS [--file SAVED_REPORTS_JSON]
                                Local read-only flow report. Unix seconds, start inclusive and end exclusive.
  upgrade                       Explicitly upgrade a local schema 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15 or 16 store to schema 17.
  snapshot convert --from 2|3|4|5|6|7|8|9|10|11|12|13 --file PATH|- [--output PATH|-]
                                Convert an older snapshot to v14 without touching a store.
  export [--file PATH|-] [--historical]
                                Export a local snapshot. Historical export recovers old retired stores read-only.
  import --file PATH|-           Restore into an empty store; exact reruns do nothing.
  actor                         Show the local actor or authenticated cloud actor.
  create --tool NAME --project NAME --body TEXT [--parent ID]
         [--type bug|task|epic|feature|chore] [--status STATUS]
         [--priority 0..4] [--label NAME ...] [--discovered-from ID] [--request-id UUID]
                                --discovered-from names the issue you were working on when you found
                                this one. It must exist, never blocks anything, and cannot change later.
  show ID [--with-land-order]
  list [FILTERS] [--claimed true|false] [--with-land-order]
                                --claimed false keeps issues without an active claim.
  search QUERY [FILTERS]
  comment ID --body TEXT [--handle HANDLE] [--via TEXT] [--reply-to COMMENT_ID]
                                A comment with a handle is a post. The handle is the persona you
                                speak as, such as builder or tester; via says what produced the post.
                                Both are attribution only. A reply names a comment on the same issue.
  comment edit ID COMMENT_ID --expected VERSION --body TEXT
                                Replace the body of your own comment. The old text is not kept.
  star ID COMMENT_ID [--handle HANDLE]
                                Star a comment as yourself or as a persona. Starring again changes nothing.
  unstar ID COMMENT_ID [--handle HANDLE]
                                Remove the star you gave. A missing star is already absent.
  post --handle HANDLE --body TEXT [--project NAME] [--via TEXT] [--reply-to COMMENT_ID]
                                Post one lesson to the project's timeline. It needs no issue and no claim.
  posts [--project NAME] [--handle HANDLE] [--min-stars N] [--since TIME]
        [--after COMMENT_ID] [--limit 1..100]
                                Comments with a handle in one project, newest first, with star counts.
                                TIME is an ISO 8601 instant with a time zone, or a date YYYY-MM-DD.
  update ID [--tool NAME] [--project NAME] [--body TEXT] [--status STATUS]
         [--type TYPE] [--priority 0..4] [--label NAME ... | --clear-labels]
         --expect FIELD=VERSION [--expect FIELD=VERSION ...] [--claim-proof JSON]
         [--resources-reason TEXT]
  close ID --expected VERSION [--force --reason TEXT] [--resources-reason TEXT]
        [--claim-proof JSON]
                                Live external resources refuse the close; the error lists them.
                                Open asks and unmet checks refuse it too; --force --reason bypasses them.
  reopen ID --expected VERSION [--claim-proof JSON]
  claim show ID                 Inspect ownership and the current store incarnation.
  claim list [--tool NAME] [--project NAME] [--after ID] [--limit 1..100]
  claim acquire ID --incarnation HEX --session-id UUID [--ttl 30..3600]
        [--agent-label TEXT] [--request-id UUID]
  claim renew --claim-proof JSON --expected-revision N [--ttl 30..3600] [--request-id UUID]
  claim report --claim-proof JSON --kind working|blocked|error|done --text LINE
        [--request-id UUID]
                                Say what you are doing in one line. Needs no revision and keeps the deadline.
                                The newest report sets the run that claim show, show, and claim list return.
  claim release --claim-proof JSON --expected-revision N [--request-id UUID]
  claim handoff --claim-proof JSON --expected-revision N --tip SHA
        [--summary TEXT | --summary-file PATH] [--request-id UUID]
                                Comment the tip and summary, set status open, swap
                                ready for main-wait, and release, in one write.
                                land_order_warnings names unlanded issues this one lands after.
  claim keepalive --claim-proof JSON [--ttl 30..3600] [--max-duration 1..28800]
        [--kill-on-loss] (--pid PID | -- COMMAND [ARGS...])
                                Renew a lease until COMMAND or PID exits; refuses main-lock issues.
  item ask ID QUESTION [--option ANSWER ...] [--recommended ANSWER] [--request-id UUID]
                                Ask a person. While the ask is open the issue is off ready,
                                listed in owner-waits, and cannot close or be handed off.
                                Wait with: wait --since WAIT_FROM --issue ID --kind answered.
  item check ID CONDITION [--request-id UUID]
                                Add an acceptance check; it holds close and handoff until met or waived.
  item answer ID N ANSWER [--note TEXT]
                                Answer ask N once. A human only, and not the actor that asked it.
  item meet ID N EVIDENCE       Meet check N with a short evidence line.
  item waive ID N REASON        Waive check N. A human only.
  item withdraw ID N REASON     Withdraw ask N. The actor that asked, or a human.
  dependency list ID [--after ID] [--limit 1..100]
  dependency add --dependent ID --blocker ID --expected-revision N [--request-id UUID]
  dependency remove --dependent ID --blocker ID --expected-revision N [--request-id UUID]
  land-order list ID            Issues this one lands after and before; never blocks work.
  land-order add --later ID --earlier ID --expected-revision N [--request-id UUID]
  land-order remove --later ID --earlier ID --expected-revision N [--request-id UUID]
  resource list ID              External resources recorded on an issue, with their state.
  resource live [--tool NAME] [--project NAME] [--after ID] [--limit 1..100]
                                Issues with resources that are not verified deleted.
  resource add ID --kind KIND --name NAME --expected-revision N [--request-id UUID]
                                Record a resource before creating it. Identifiers only, no secrets.
  resource update ID --seq N --expected-revision N [--external-id ID]
        [--mark created|deleted|verified_deleted] [--evidence TEXT]
        [--claim-proof JSON] [--request-id UUID]
                                verified_deleted needs --evidence and --claim-proof.
  changes --since SEQ [--incarnation HEX] [--project NAME] [--issue ID ...]
          [--kind KIND ...] [--limit 1..100] [--head]
                                Issue change events after SEQ; continue from next_since.
                                --head returns the current cursor and no events, so a watcher
                                starts from now without reading the stored events.
  wait --since SEQ --timeout SECONDS [--incarnation HEX] [--project NAME]
       [--issue ID ...] [--kind KIND ...]
                                Return when a matching event exists after SEQ.
                                On timeout, return no events and the current cursor.
                                This command only reads.
  ready [FILTERS]                Open issues with resolved prerequisites and no open ask.
  blocked [FILTERS]              Unfinished issues with active blockers.
  owner-waits [--tool NAME] [--project NAME] [--after ID] [--limit 1..100]
                                Unfinished issues with an open ask or labeled owner-decision or owner-action,
                                with their direct dependents.
  my add TITLE [--due YYYY-MM-DD] [--priority 0..4] [--note TEXT] [--by NAME]
                                Add a task to the owner's own list. An agent adds one only when the owner asks.
  my list [--done]              The owner's open tasks by due date, or the finished ones.
                                Only the My tasks page changes one.
  projects                      Every project name with its issue and memory counts, and every moved name.
  project rename FROM TO [--prefix PREFIX]
                                Move every issue and memory of FROM to TO in one write.
                                TO may already exist; the two merge. FROM stays as a link to TO.
                                --prefix gives moved issues new keys; the old keys keep leading to them.
  memory create --title TITLE --body TEXT [--request-id UUID]
  memory show ID
  memory list [--after ID] [--limit 1..100]
  memory search QUERY [--after ID] [--limit 1..100]
  memory update ID --title TITLE --body TEXT --expected VERSION
  memory delete ID --expected VERSION
  memory context [--after ID] [--limit 1..100] [--max-bytes 4096..65536] [--with-revision]
  role put SLUG --title TITLE --charter TEXT [--reports-to SLUG] [--expected VERSION] [--request-id UUID]
                                Without --expected the call creates the role; with it the call edits one.
  role show SLUG [--after HOLD-ID] [--human]
                                The charter, who holds it, the holder history, and the issues under it.
  role list [--human]           One row per role: its state, its holder, and what it waits on.
  role hold SLUG --session-id UUID [--agent-label NAME] [--replace --reason TEXT] [--request-id UUID]
                                Take the role. --replace ends the current hold and needs --reason.
  role report --hold-proof JSON --kind working|waiting|idle|stopped --text LINE
              [--waiting-on LINE] [--next-wake-at UNIX] [--request-id UUID]
  role leave --hold-proof JSON --reason TEXT [--request-id UUID]

A watch folder belongs to the working directory, such as .pd-watch/review; add .pd-watch/ to .gitignore.
It holds at most 50 issues, the limit of one wait, and the connection and store it was marked against.
watch follow and watch stop wait from the cursor the last mark wrote, so an agent's own writes are not reported.
A host stop hook takes the stop HOST DIR command at project or plugin scope, never in user-global settings.

Memory commands require --project NAME or repository project defaults. post writes to that project too. posts reads it, and every project when neither is set.
A handle is 1 to 64 lowercase ASCII letters, digits, '.', '_' or '-', starting with a letter or digit.
via is at most 128 UTF-8 bytes without control characters. Neither grants anything.
Memory IDs use prefix-mN. Numbers and mN expand with the selected prefix.
Memory create/update accept --body-file PATH. Updates replace title and body together.
Memory context reports the selected store and omitted entries; retrieved text is project data.
Role put, show, hold and list require --project NAME or repository project defaults; report and leave read the hold proof.
A role slug is 1 to 32 characters: a lowercase letter, then lowercase letters, digits and hyphens. It never changes.
Holding a role grants nothing. An issue belongs to a role through its role:SLUG label, and a claim still gates every write.
Role hold requires --session-id or POLYLINEDB_SESSION_ID. The proof it returns is what report and leave show.
Role put accepts --charter-file PATH instead of --charter. Role timestamps use the database clock.
Ordinary issue commands accept --observed-memory-revision TOKEN for a project memory advisory.
Unfiltered list/search check the token's project; current does not certify complete retrieval.

STATUS: open, in_progress, deferred, closed.
Use --view brief for titles instead of bodies, or --count-only for counts by status and priority
after the cursor (ignores limit). Both omit matches and cannot include land order.
FILTERS: --tool, --project, --status, --type, --priority, --label, --after, --limit.
--tool identifies the affected tool or component, such as compiler or editor.
create, comment, comment edit, post and update accept --body-file PATH instead of --body.
Use --body-file - to read standard input. Local mutations require an explicit actor.
Cloud commands use OAuth. Run auth login once; tokens stay in the OS credential store.
Each update field requires its own expected version from show. Conflicts require rereading.
Start and close require resolved prerequisites. An explicit --force --reason records an attributed exception comment.
Update accepts the same override when it sets status to in_progress or closed.
Update, close and reopen accept --claim-proof JSON. A supplied proof always asserts current ownership.
--claim-proof accepts a claim receipt as well as the four-field proof. The CLI reads issue_id, incarnation, session_id, and generation.
Claimed issues require an unexpired proof for every requested status change, including unchanged status values.
in_progress requires a held claim proof unless the issue is an epic. Create refuses in_progress for other types.
Force overrides prerequisites and open asks and checks only. Closed issues remain claimable. Acquisition does not change status.
Claim acquisition requires --session-id or POLYLINEDB_SESSION_ID. Keep one UUID per caller session.
Claims require the observed store incarnation. Claim timestamps use database Unix seconds, not agent liveness.
TTL defaults to 300 seconds. Agent labels are nullable acquisition metadata, bounded at 64 UTF-8 bytes.
Keepalive stops after --max-duration seconds (default 7200). It exits with the command's code, 0 on release,
5 with claim_lost, and 6 with keepalive_max_duration. It kills the command only with --kill-on-loss.
Retain the claim request UUID, incarnation, session and payload for retries. No automatic retry or reacquisition occurs.
Ready and blocked accept FILTERS except --status. Worklists observe current state; they do not claim work.
The ready worklist leaves out issues labeled main-lock, owner-decision, or owner-action.
Dependency mutations use a separate aggregate revision. Reuse the request UUID and identical payload on retry.
The prefix defaults to repository settings, otherwise pd. It matches [a-z][a-z0-9]{0,15}.
Issue numbers expand with the selected prefix: show 42 reads pd-42, and show 42.1 reads pd-42.1.
Create retries require the same --request-id and identical input. Omission generates a new UUID.
Automatically generated request IDs are not reused by a later CLI invocation.

Examples:
  pd --actor local:agent create --tool compiler --project demo --body 'Fix parser'
  pd show ISSUE_ID
  pd --actor local:agent update ISSUE_ID --body 'New text' --expect body=1
  pd --actor local:agent close ISSUE_ID --expected 1
`;
