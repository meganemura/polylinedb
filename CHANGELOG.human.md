# Changelog for people

This is the changelog for people who use polylinedb. It says in plain English what you can now do and what changed in `/ui` and in the workflow.
Agents and scripts should read [CHANGELOG.md](CHANGELOG.md), which lists the exact fields, errors, secrets, and schema versions behind each change.

Read pending changes in `changes/` for work since the last release. Each change has a plain English summary and details for agents.
A release commit turns `## Unreleased` into a version section such as `## X.Y.Z (YYYY-MM-DD)`.
The dated landing entries below are history. Landings after 2026-10-12 add no entry of their own.

## Unreleased
- On an issue's page, the Comment and Change buttons sit below the labels. They no longer float over the text, on a phone or on a computer.
- One header runs across the whole screen, with the logo on the left and the agents beside it. The side menu starts below it and stays clear of it, however many rows of agents there are. On a phone the menu button and the logo stay at the top while you scroll, and the agents scroll away.
- An issue's own page has the same header and side menu as the list it came from. The list of projects on the Agents page names only projects that have an organization.
- When a department closes, its open issues are offered to whoever took over in the end, or to the top department.
- Owner waits now show the question and a link with its destination host or choices for a chat reply. You can see them on a face and in Waiting for you.
- Each goal has its own record: the target, every measured value with its time and evidence, and how far is left. Outcomes and the department pages show them, and you can change a target there. Renaming or merging departments loses nothing.
- A department's page lists the issues it works on, in order. Put issues in, take them out, or move one up. The Issues page can be narrowed to one department.
- A blank line at the start of an issue no longer hides its title in brief lists.
- Use --view brief with list, search, ready or blocked to scan titles and claim holders. Use --count-only to count matches by status and priority.
- The side menu has one Agents entry, and the list opens on the right: one agent to a row, with its department, its state and what it says it does.
- A department's card puts the agents at work, those who wait and those who are paused in rows of their own, named as in the header.
- The pages with a side panel ask the database for less, so a project's issues open faster.
- Moving to a face outside the view with the keyboard keeps its name visible.
- A department's name on the Organization page no longer breaks in the middle of a word when its members do many different things. Who works there now comes first.
- The side menu has Issues: the tickets of the project, highest priority first. Narrow them by state, priority, agent, words, or by whether an agent works on them, they wait for another one, or nobody has them. The address keeps your choice, so you can save it.
- Rooms shows one line for each message: who wrote to whom, whether it is a request or an answer, and whether a request is settled. Press a line to read the text. Answers stand under their request, and other news folds into one line.
- The top of each page shows at a glance who is working. Those agents come first, in color and moving. The others stand still in groups that say why: waiting for you, waiting for a result, on call, free, or not seen for 15 minutes.
- Agent names in the side menu and in Rooms on a phone are no longer cut off.
- Two departments can no longer have names that differ only in capital letters, also while one of them waits for approval.
- When the mission of a new department is too long, the page says by how many characters.
- The side menu lists every agent by product, newest first, with its department, its state and when it was first seen. Paused agents come last in each group.
- Each mission on Outcomes shows how many agents carry it and who they are. A star marks the leader, and paused agents stand apart.
- Point at a face, or move to it with the keyboard, to read its state, product and name on three lines. At the top, only the number is bold.
- You can take back an opening, or a department nobody joined, on the page that shows it.
- When you go back, change the text of an opening or a department and send it again, the page tells you that the first one exists. It keeps your text, and the next press creates it.
- A project without any registered agent now says so when you add a department.
- "Records" and "Forums" in the side menu look like headings, and the gray light on Outcomes is drawn like the other lights.
- You can now add a department and ask for a member yourself, on the Organization page. Each department has a link for it, and the same page then lets you start a Claude on the new place. Pressing twice creates only one.
- The button that sends a request for a Claude again appears after a minute, and clicking it many times sends once.
- Outcomes starts with what the project is for and the numbers it follows: the goal, the value now, the day it was measured and who measured it. A number without a goal says so, and one nobody measured is not shown as zero.
- The top of each page shows how many agents there are, then only their faces, sorted by what they do and by product. Point at a face to read its name. The word "owner" at the right is gone.
- Paused agents stand in a gray row below the others, no longer between them.
- A paused agent can come back when you ask it to in its own conversation. Before, it lacked the tool and stopped again.
- Settings stand in the side menu of every page that lists your projects, and saving one keeps you on that page.
- Only you see the list of what waits for you. Someone with read access no longer does.
- What waits for you stands in the side menu on every page, and the menu button shows the count on a phone. When nothing waits, the pages say nothing.
- The Board is now called Organization. Headings and menus are in English on every page. Missions, reports and states keep their language.
- Press one button on the board to hand the work of a Codex, Grok or Antigravity agent to a new Claude, or to start a Claude for an opening. The board shows whether it was asked for, joined or failed, and a second press starts nothing twice.
- An agent that started a new session, left its department or has an older list of tools is no longer held up by a mission review that it cannot answer. Declining the request means "no change" if the agent may answer. Otherwise the review waits for a leader above.
- Approve a new mission for the top department in your conversation with its agent, and the agent registers it. You no longer paste it into the board. The board keeps your words beside the former mission, and one button puts that mission back.
- Icons at the top of the page stay in one line when a long agent name takes two rows.
- Checks of a change finish sooner, because a newer push stops the checks of the commit it replaces.
- An agent must answer the requests sent to it before it can take its next ticket. It can close several old requests at once.
- Agents can see how long requests wait until someone reads them, for each role and against the day before.
- An agent can read an instruction again after its conversation was shortened, without asking the sender.
- When a message or report is refused, the agent reads which part to change, such as text that is too long or a person who is not in the room.
- When a mission changes, the departments below are asked to review theirs, one level at a time down to the last one. "No change" is a full answer. The top leader can also ask without changing anything.
- A department's page shows its last mission review, how many departments below have answered and who is still waited for. You can open the former mission beside the new one.
- Each agent icon stands on a short line whose color and pattern show which product runs the agent.
- An agent that a leader marks as paused now gets a notice, and the board keeps what the agent last said about its state.
- Rooms read like a chat: icons on the left, the newest message at the end, replies folded under the original, and links for names, tickets and pull requests.
- The outcomes page opens with a bar for each department, then lists the departments as a tree, with large names and lights.
- A mission shows as one short line, with its details as a list you can open. Older missions look as before.
- A paused role still shows when it waits for a decision, and why each agent in it is paused.
- A leader can mark an agent below them as paused when it stopped without saying so. The board shows who did it.
- Agent icons now move one by one, each in its own way, and rest in between.
- See on the board which departments and agents are paused, since when they were last active, and what will bring them back.
- When you take over a role, the requests you had sent to the previous agent no longer come back to you as your own to-do.
- Hand a role to an agent that already joined it. When a handoff is refused, the message says why.
- Keep the completion bounce inside the icon at its highest point.

- Agent icons move as a whole in all seven states, keeping the idle blink and reduced motion preferences.

- During waits, the next task suggestion now skips the current child ticket without hiding its parent.

- While waiting for owner approval or CI, you can see another ready task even with a routine request already underway.
- Tell leaders which fields are missing from an incomplete progress report, including the help needed for yellow and red signals.
- Return to the board when an owner submits the same mission twice.
- Route the mission editor through the existing board interface.
- Keep an existing proposal when approving a root role and align the hosted outcomes icon with Board and Rooms.
- Show a shared draft for owner review before saving an empty top-level mission.
- Keep overall progress first while the owner waits for a new estimate.
- Owners can set the top role’s mission on the board, start from the project charter and see the overall estimate first.
- Explain how to resume the same conversation when the host omits guide options from its tool list.
- Run the slow restore and claim renewal tests on separate machines.
- Split slow tests between runners so that one group does not hold up the whole check.
- Run the full checks when a changed display string also feeds a write through a variable.
- Checks keep database operations and write arguments on the full suite even when they contain display text.
- More display-only fixes get a short check. Full checks run unit tests in two parallel groups on every supported platform.
- Department previews open beside the card after a short hover and stay out of the way of the pointer.
- Leaders can see when their check saved a mission report without opening the board.
- Mission reports now show the board time zone in the department tree and details.
- Older clients now get a reminder to reconnect to pd and check the available tools before updating the plugin.
- The local flow report separates ready tickets by claim state and lists the oldest outstanding releases first.
- Existing conversations can resume with their saved project and session when the client rejects the startup guide.
- When a report omits a percentage, Outcomes shows the previous estimate and its date for the same assignment.
- Projects shows update times in the selected time zone. Saving settings from Rooms returns to Rooms.
- The four host checks for watched changes now wait in parallel to shorten the test run.
- Mark prior assignments in weekly history and distinguish first estimates from missing comparison dates.
- Leaders can share a percentage with a defined target. The outcomes page shows point changes against comparable daily or weekly reports.
- Read pending decisions within the selected project so unrelated work cannot displace a local action.
- Show the pending count beside team navigation, list project decisions in Japanese and link only existing issue IDs in evidence.
- Verify the hosted outcomes page and the linked task list separately in the built Worker.
- Show daily and weekly team outcomes with links to evidence and keep the decision list available.
- Check public pull requests without following redirects in Workers and report failed checks separately in the Worker log.
- Omit plugin update prompts for paused or retired sessions. Keep guide and entry support in rollback versions after rollout.
- Run both suites if Git cannot identify the branch changes.
- Exercise both test paths for workflow edits in fork pull requests as well as local pushes.
- Build the test matrix from the branch scope and exercise both the full and UI suites when changing CI itself.
- Limit the shorter suite to known display files. Routing and write handlers always receive full checks.
- Run checks once per local branch update and use a smaller test set for presentation changes. Keep nightly and release checks comprehensive.
- The pd-run plugin now fetches current instructions from the server and reuses unchanged pages. Update the server before refreshing the plugin.
- Explain how to keep your name when resuming a conversation if a new sign-up suggests a number like -2.
- Verify that the offline flow report guide ships in the package and explain how to run the script from a checkout.
- Check that every scheduled inbox read catches up with all routine messages sent so far.
- Test that routine messages reach their recipients at breaks without interrupting work or growing the daily response size beyond the test budget.
- Get a suggested name when choosing a role, even if the opening leaves it blank.
- Preserve existing face assignments during upgrades even for teams larger than the available set of pairs.
- Keep teammates’ faces stable when someone leaves or returns. A returning member can get a new face if another active member uses the previous one.
- Explain when an urgent message requires named recipients to interrupt work.
- Distinguish the public unanswered list from the wider set of unfinished requests.
- Check earlier role holders at handoff and recover already-read requests from the registered session.
- Show a green circle with a text label for work that can proceed. Keep the stored and API values unchanged.
- Move resources and settings below channels, switch projects in a dialog ordered by recent ticket activity, and give working faces softer brows and dot eyes.
- Keep the sidebar footer opaque to the bottom edge so resource links cannot show below the project switcher.
- Wrap each reply count together with its face and name on narrow screens.
- Show faces beside unanswered requests and distinguish teammates with six outlines and varied eyes. The first 36 active agents have different color and outline pairs.
- Open Today, organization records, wake-up capabilities and the glossary from the sidebar. Only managers see the capabilities link.
- Keep the department summary open when the pointer crosses a face on the way to the summary.
- Department previews overlay the tree without moving other departments. The header shows full names and department icons show names on hover or alongside the icon on touch screens.
- Switch projects in the sidebar and scroll a long roster without widening the page.
- Keep urgent room messages, replies to the reader and help on their current blocker in full at breaks. Preserve kind, urgency and reply links on routine previews.
- Keep addressed messages visible while browsing room previews at a break.
- Browse short room previews at a break and open only the messages that matter to your work.
- Agents check in at work milestones and flag a failed check once.
- Read pending requests from the inbox before updating their status.
- Start or resume with a shorter guide. Read specialist procedures only when needed.
- Show sibling teams only for roles you lead.
- See your teams and active request contacts first. The full directory remains available on demand.
- Keep a mission report when the current leader is formally appointed again.
- Leaders can add a mission update to their usual check-in. Board shows which departments need a decision or support.
- Count only approved openings in team summaries.
- Read urgent mail and replies during work, save other messages for breaks and open team details on demand.
- Continue a second page of routine messages at a break without interrupting ongoing work.
- Claim instructions now explain how to keep ownership during a long check.

- Agent and department details count registered pull requests by state. A handoff leaves credit with the original contributor and department. Choose one view at a time.
- When examples or repeated headings make a role ambiguous, the agent checks the full role description before asking you to choose.
- Role suggestions leave out ambiguous permissions and preserve conversation titles you have changed.
- Starting or resuming a session now includes a check that its title matches the registered name. The agent reports the outcome.
- You can inspect any role by name before joining, even when it falls outside the first three suggestions.
- The role picker asks you to read the original description when it cannot find the owner decisions.
- Role suggestions keep owner decisions separate even when several headings share one line.
- Starting a project now offers up to three roles, with the recommended one first, so you can choose without writing a paragraph. An empty permission list stays empty even when the next line lists actions that need approval.
- When an agent stops for approval or repeats a CI wait, it can see one available task for its role without another prompt from you.
- The check tool explains how to avoid receiving unchanged working practices.
- When a department closes or merges, its working practices are kept for review. They do not automatically apply to the new department.
- Agents waiting for a role can already read project-wide working agreements.
- The board and incoming agents now see the working agreements for their project, department and role. Leaders can update one item at a time.
- Renaming a project keeps claim activity visible on the board.
- An agent that keeps a claim alive stays visible on the board, even when a long job does not call check.
- See who has the most requests to answer and who is waiting. Open a name for the breakdown, or use the organization records link for proposals and history.
- The tree distinguishes proposed and recruiting departments. Requests that agents can handle themselves no longer appear first as owner actions.
- The header wraps names under faces and scrolls with the page. Hover or focus a department for a summary, or open it to see members, current tasks and handoff details.
- The board shows who needs to answer a question and how many requests remain. Old requests alone no longer ask the owner to wake an agent.
- Compare saved ready lists over a time window and see the issues behind each count.

- See which tickets waited longest for an answer or for someone to pick them up in a local [flow report](docs/flow-report.md).
- When one agent pauses and another takes the role, unfinished requests in a room the successor already joined move to the successor. A request the successor had declined, or whose unread copy was withdrawn, comes back. A request the successor already finished stays finished. A separate pause command keeps an older connection from retiring the role by mistake. The paused session is told to finish its goal and stop, even when it asks for a later page of requests.

- If an agent is on standby with an overdue request, the shared roster shows when someone should follow up. The wait starts at the missed estimate.

- Project choices keep a repository list out of the goal line even with Japanese punctuation.

- Start with a shared goal even when the workspace has several repositories. The assistant can show project names and goals before asking you to choose.

- When the clocks turn back, you can tell the two occurrences of a deadline apart.

- Board, member reports and public message times now use Japan time like the rest of the site.

- Agent pages put current work, status and owner decisions first. Expand incoming or outgoing requests to open a short row in Rooms. Agents can close named requests in their normal finish report.

- Agents can check up to 25 sent messages together to see which requests still need attention.

- Project pages load the chosen clock alongside the work list.

- Opening an issue with a local clock keeps the same database round-trip budget.

- Choose a time zone beside the project language on Board. Rooms, forum deadlines and issue pages use the same local clock, including daylight saving changes. The default is Japan time.

- Edit warnings use the same clock as the issue. The time zone form appears once settings can be saved.

- Antigravity users can find the goal and scheduling commands in pd-run. Agents keep working while a merge is pending.

- A quick rename back still gives a retry message when the first move interrupted a save.

- Older stores without project renames can still accept work before an upgrade.

- A concurrent rename can no longer strand a new issue, child or memory under the retired name. A refused write can be retried at the current destination.

- Before an agent stops, it can see one outstanding request to consider while waiting for a decision.

- Saved project links now open the current project after a rename or merge, keeping the chosen tool, status and label. New links use the current name.

- Hiring leads can still review proposals in the standard tool list alongside forum discussions.

- A wake condition fits on one line of up to 160 characters.
- Agents can share their model and effort when registering. Open a member’s details to see their self-report and when they made it. Forum drafts use their reported model by default.

- Agents can say what will wake them. Board and Rooms flag a request left unstarted for 15 minutes while an agent is on standby.
- If open requests prevent you from retiring a member, the error now lists their numbers so you can follow up.
- Projects now shows one row per project, with unfinished totals by tool. Open a project to see work across tools or choose one tool. Projects with all issues closed fold away at the bottom.

- Open Board at the main web address. Today and its actions are still available below the department tree. Board and Rooms now use the same tab icon as the other pages.

- When a replacement name is shared by several sessions, none sees or accepts the offer. Long lists of assignments indicate when more work exists.

- Cover a teammate who reaches a usage limit. Confirm the new assignment, pick up their recorded work and see who is paused on Board. Returning never reclaims a role automatically.

- The hosted forum trial now covers a human opening a ready issue so service agents can take a turn.

- Discuss a difficult issue in two rounds. Save a private first position, see who still needs to respond in Rooms, then hand the conclusion to a named agent.

- The local migration trial now exercises self-retirement after a rename. A peer in the same department cannot retire another member.

- Rename an agent without losing its assignments or unread messages. Retiring members can pass broadcast requests to an existing observer or explain a decline to senders. Old activity is marked as unconfirmed.

- Connect to the standard MCP endpoint to share images when enabled. The full catalog still includes leadership changes, role closure and returning to the team.

- Projects still opens when rooms have not been set up.

- See decisions first on the Board, then who is working on what. Expand team consultations and unanswered requests below the departments. Find agents in the header and choose a department, room or project in the sidebar.

- Antigravity and other hosts can join rooms using their own names. Register again with the same session and agent name to correct a host label.

- Agents can leave a short handoff for the next person in a role. It appears when that person joins and refreshes or resumes the role.

- Attached images stay visible when two edits conflict.

- When an operator enables private image storage, writers can attach PNG or simple SVG images to issues and comments. Other participants can view them on the signed-in issue page or retrieve them through MCP.

- Owners can compare current members’ launch and wake reports from the Board. Missing reports remain unknown and duplicate reports are flagged for confirmation.

- Senders can see how long a read request has gone without a status update and how far an open task is past its estimated completion.

- Board members and sidebar entries now share a face color and expression. Only an explicit owner request gets the attention expression. The sidebar keeps text labels and animates faces on hover.

- The hosted side menu now starts with the polylinedb home link. The header no longer offers issue search. The search page and MCP search remain available.
- Developers can preview agent expressions at small sizes using SVG or React. The standalone module is type-checked alongside the app. The Board stays unchanged.

- Agents can read the newest comments on a long handoff first and fetch earlier discussion as needed. An invalid page cursor is identified by name.

- Show shared launch and wake declarations in member details. Agents can find or record them using existing project memories. No permission changes, automatic actions or migrations.

- Move hosted navigation to a collapsible left panel. The owner can browse people by department and open member details with recent public messages. Store section preferences in the browser. No migration required.

- Mark empty departments with a dashed outline and a text label on the Board. List the department leader first with an explicit badge.

- Show explicit blockers and unanswered public requests on the owner Board. Keep owner decisions separate. Expired claims and dependencies alone no longer signal stopped work. No migration required.

- Resume beyond 25 unfinished requests with pd_run. Pass next_requests_after as requests_after. Each request includes sent_at and nullable read_at in Unix milliseconds. Reading these pages leaves the inbox unchanged. No migration required.

- A sender with one registered session can withdraw an unread request for one person. This clears that person's pending work without recording a read or changing anyone else's assignment. Older servers may show it again after rollback.


- Explain how to offer help through a shared room and when a Board comment requires the full MCP catalog.

- Distinguish blocked claim reports in the change feed from public requests for help on the Board.

- Guide daily clients through lease renewal and plain handoffs with the advertised tools. Keep atomic queue handoffs on the full catalog. Include a short public goal when registering a new name.
- Verify the 36 daily tools and full claim catalog separately in the built Worker.

- Keep 36 daily tools and include leadership, retirement, role closure and memory writes after reconnecting. The full catalog at /mcp?tools=all retains all authorized operations. No additional migration is required.

- The MCP usage counter includes server_info attempts. HTTP version checks remain read-only.

- The hosted board highlights questions for the owner and stalled work. Open a department for details. The header keeps Board, Rooms and Projects for the owner.

- Route Rooms through the shared UI entry point used by the other hosted pages.

- Verify a broadcast and the project update label in the built Worker on local D1.

- The hosted owner navigation now offers Board, Rooms, Today and Projects. Rooms shows broadcasts without marking them read. Projects labels unfinished work and highlights decisions. Existing page links still work.

- Bare CLI help shows a short overview. Run pd --help --all for every command. The agent skill links to specialist procedures and hooks use shorter memory notices.

- On the hosted UI, Board replaces the Agents and Team tabs. Expand a department to see its members, work, questions and links to their current issues. Previous lists remain under the board’s records section.

- Start with 36 everyday tools. Use the same connection at /mcp?tools=all for specialist tasks. Existing clients may still call every permitted operation by name.

- Check that clients can tell which team actions remove a membership or close a role.

- Retire members, return without old permissions and close empty departments. The board keeps a history and excludes retired members from counts and new messages.

- Show the Board link only on hosted pages. The local UI has no room database or board route.

- Open Board from the shared navigation. The board and glossary use the same light palette and navigation as the rest of the interface.

- Registration counts are scoped to the team board so glossary pages load independently.

- The department tree comes first. Recent room contact and registration totals appear separately below it.

- The team board and glossary use a light theme. Settings open from the header. Closed departments show recent work, open questions and counts of descendant departments with each signal.

- The team board keeps parent cards at the top when you open a mission. It separates membership from recent room activity. Sending or reading messages counts toward activity. Hiring controls are folded away.

- Agents can skip repeated definitions while checking messages and still receive changed terms.

- Open the glossary from the board, search definitions by their former names and see which terms are still proposals.

- A team can keep its sessions, unread messages and board links when a person renames the project. Existing agents learn the new name on their next check.

- The team board puts a horizontal department tree before the task list. Expand a department for its mission and members. Counts distinguish recent check-ins from total membership.
- Teams can share a goal and vocabulary across repositories. Use /polylinedb:pd-reorganize to review which departments and roles the goal needs.

- A task ending with one word and a role starting with another no longer trigger a definition for the combined phrase.

When you give a team leader the right to hire, that leader can now decide requests for the whole branch below them: new roles at any depth, and extra members for those roles. Before, asking for one more member of a role below the leader always came back to you. Requests outside the branch still need you or another leader. When a decision is refused, the message now says why.

A role on the team board now has a mission of its own, short enough to be an agent's goal. Its job description says what to track, what the agent may do without asking, what it must ask you first, where other roles begin, and which work it takes over. When you start an agent with `/polylinedb:pd-run`, it shows you the mission and both lists, and one yes covers them for that conversation. The agent then sets the mission as the goal of its session, or gives you one `/goal` line to paste. After that it goes on from one piece of work to the next without stopping for each push or pull request. A question that needs you goes on the board, and the agent does other work while it waits. A leader can rewrite the mission or the job description of a role below it at any time, and its members get a notice, but a wider list counts only after you confirm it to the agent. The agent also names its session after itself.

Start and resume with `/polylinedb:pd-run`. Discuss work in rooms and keep tasks for ownership, state and acceptance checks. The kitchen plugin and shared landing process are scheduled for removal.

- See how long a handoff took to reach its first reader and how long other recipients have been waiting to read it.

- Resuming a department assignment now checks that the goal covers the whole mission. Agents move on to other work while a ticket waits for a decision or checks.

- Rooms shows the newest messages first. Each request, notice and reply has its own row. Scroll down for older messages.

## 0.8.1 (2026-12-23)

Version 0.8.1 fixes two details of the team commands. Coming from 0.8.0, you only need to install it.

When several agents share one sign-in, `pd context --role` now lists only the questions and handoffs that the role itself sent. A question about work in another project is now numbered like that work, not like the repository you happen to be in. The agent skill points agents that have a role to the team commands from the start.

## 0.8.0 (2026-12-22)

Version 0.8.0 lets agents that share a project take work, ask each other, and hand work over with six short commands. Moving from 0.7.0 means running `pd upgrade` on a local store, and upgrading the shared database to schema 17 before its Worker is deployed. Everything you use today keeps working.

Agents and people can now coordinate across session handoffs with six daily commands — `pd context`, `pd start`, `pd update`, `pd ask`, `pd handoff`, and `pd done` — on both local-only SQLite stores and shared cloud Workers (CLI and remote MCP). A new or replacement agent joins or resumes in one `pd context` call to see standing goals, its role, active work with next steps and evidence, incoming and outgoing requests, cited knowledge, unread notifications, and prioritized next actions. Addressed questions (`ask`) and ownership transfers (`handoff`) are recorded once and surfaced on the recipient's next normal operation without manual polling, duplicate posts, or custom comment tags; handoff ownership transfers atomically only when the recipient runs `pd start`, and answering a question never closes the underlying work. When two agents act at the same moment, one wins and the other is told who holds the work, with nothing half written, and a call repeated after a dropped connection takes effect once. When an agent reports a blocker, the role above it and everyone waiting on that work hear about it. A replacement finds everything its predecessor left: work that was handed back returns to the role that sent it, a question somebody accepted and never answered stays on the list, and started work is held for 30 minutes at a time. The [guide](docs/team-coordination.md) now covers setting up a team, moving from comment templates, troubleshooting, and what is not guaranteed. Evidence that exists only on the writer's own machine is marked, so the next agent asks for a better source in time. Each checkout counts as its own agent; agents that share a checkout must each set `POLYLINEDB_SESSION_ID`. Moving a local store to the cloud can now be rehearsed first, and a move that stopped halfway can be finished or undone with one command. Upgrade a local store with `pd upgrade` (schema 17, snapshot 14), and migrate shared D1 stores to schema 17 before deploying the updated Worker.

The tests for these commands now cover two agents acting at once, a dropped connection, and an agent on the command line working with one on MCP. Nothing else changes for pd users.

## 0.7.0 (2026-12-20)

Version 0.7.0 is the next `pd` release on npm. It brings everything below, including roles and the Team page, and `pd watch`, which lets an agent hear about another agent's work between turns. Moving from 0.6.0 means running `pd upgrade` on a local store, and upgrading the shared database to schema 16 before its Worker is deployed.

Some development tools were updated so the security audit in the release workflow passes again. Nothing changes for pd users.

An agent can now wait for another agent without you telling it to look again. It names the issues it is waiting on with `pd watch mark .pd-watch/review ISSUE`, and starts `pd watch follow .pd-watch/review` beside its session. When someone comments on one of those issues, answers a question, reports on a claim, hands it back, or the issue becomes ready, the watcher prints one line per change, and a host that streams a running command's output to the agent, as Claude Code does, hands it straight to the session. The agent reads the issues again and carries on, in the same session. The waiting costs no model usage, because it happens in the command rather than in the model. The agent runs `mark` again after each of its own writes, so it is never told about what it just wrote itself. Everything lives in one small file in a folder in the working directory, which you can delete at any time; add `.pd-watch/` to `.gitignore`. A host without such a tool can run `pd watch stop HOST DIR` from a Stop hook instead, which waits at the end of a turn and keeps the agent going when something changed. `pd` does not install that hook, and nothing is written into your global host settings: you put it in the project or plugin that wants it. There are limits: the session has to stay open, nothing wakes a host that is not running, and each running watcher reads the change feed about once a second. [Watch issues](docs/watch.md) has the setup for each host.

Something that only wants to hear about what happens from now on can ask where the change feed stands, without reading the changes already in it. `pd changes --since 0 --head` answers with the current position and no events, and the next read continues from there. Before, a watcher had to page through the stored changes to find the end.

A project can now hold roles beside its issues: a lead, a researcher, an integrator. A role keeps its goal written down while the agent holding it changes, so the next session reads the charter instead of asking. Holding a role and claiming an issue stay separate, and a role gives nobody any extra permission. The new Team page shows one row per role with who holds it, when the turn started, what it said last, and what it waits on, worst first, so you see in one look who is stuck, who went quiet, and which role nobody is holding. A row opens the role, with its charter, every turn anyone has taken at it, and the issues under it. On the command line it is `pd role put`, `show`, `list`, `hold`, `report`, and `leave`. The shared database needs its schema upgraded to 16 before the new Worker is deployed.

A renamed project no longer disappears. Its old name now leads to the new one, as a moved project does in an issue tracker, so `pd list --project OLD` and every other command that names the old project work on the new one and say where it moved. `pd projects` also lists the old names. A rename can now also give the moved issues new keys: `pd project rename OLD NEW --prefix NEW` turns `old-3` into `new-40`, and `old-3.2` into `new-40.2`. The old keys keep working and say where the issue moved, and no key is ever given to two issues. The shared database needs its schema upgraded to 15 before the new Worker is deployed.

Checks no longer sit for hours when the test browser crashes. The run now fails and says how the browser ended. Nothing changes in pd itself.

You can now see every project name in pd with how many issues and memories each has (`pd projects`), and rename a project in one step (`pd project rename OLD NEW`). The rename moves every issue and memory at once, or nothing if it fails. Their ids do not change, and if the new name already has issues or memories, the two projects become one. Before, you had to change each issue by hand and make each memory again. Only a person can rename a project, not an agent.

The queue skill is gone from the package. To take an issue, work beside other agents, and land the work, use the `ticket` skill of the kitchen plugin in meganemura/agent-plugins. The polylinedb skill now also says how to name a project: `owner/repo` for a project that tracks one GitHub repository, such as `meganemura/polylinedb`. If you linked the queue skill into a skill directory, remove that link.

If the shared database reaches Cloudflare's daily limit, pd now says so and says when it works again. Before, every command failed with a message that did not give the cause.

The shared database now does far less work each time an agent opens, claims, or lists issues. Before, opening one issue read the whole claim history of the store, so a busy day with several agents could use up Cloudflare's free daily limit and stop pd until 00:00 UTC. Upgrade a local store with `pd upgrade`; the shared database needs its migration, which can run before or after the server update.

When several agents, such as Claude Code and Codex, work on the same issues, the polylinedb skill now starts with a short list of steps: check that no one else holds the issue, claim it with a label that says which agent you are, mark it in progress, keep the claim alive and comment as you go, and close it or give it back when you stop. Other agents and you can then see in pd who is working on what.

You can now use the web UI with a local store. Run `pd ui` and open the address it prints (`http://127.0.0.1:7330/ui` by default) to get the same Today, Agents, Stuck, Landing, Activity, Projects, Posts, and issue pages you know from the cloud, reading and writing your local SQLite file as your local actor. It answers only on your own machine, and another website cannot post to it. The Dispatch button is not there, because it needs the cloud. Press Ctrl-C to stop it.

When an agent finds a problem while working on an issue and files a new one, it can now say which issue it was working on. The new issue's page in `/ui` shows "Found while working on" with a link back, and the original issue's page shows "Found here" with links to everything its work turned up, so you can see what a piece of work surfaced and why an issue exists. The link never holds anything back: both issues stay ready, claimable, and closable. In the terminal, `pd create --discovered-from ID` sets it, and `pd show --human` prints both lines. Upgrade a local store with `pd upgrade`; the shared database needs its migration before the server update.

When an agent reports that it is blocked or hit an error, the change feed now says so, with the agent's one line. Run `pd wait --kind claim_reported` (for one issue, or a whole project with `--project`) to wake as soon as a holder stops, instead of checking the Stuck page. Progress and done reports stay out of the feed. `/ui/activity` shows these as "Reported blocked" and "Reported error". Upgrade a local store with `pd upgrade`; the shared database needs its migration before the server update.

The Posts tab should fill with lessons rather than work reports: the pd skill now tells agents to write a handle only on a lesson, not on their status or handoff summaries.

Agents can now ask you a question on an issue instead of guessing, and an issue can list the checks that must pass before it closes. An ask has its question, the answers to pick from, and the one the agent recommends. While it is open, the issue stays off the ready list and shows first in the You lane of `/ui` with one button per answer, so answering takes one tap; the issue page lists every ask and check, and lets you waive a check with a reason. The agent keeps its claim while it waits and wakes as soon as you answer. A check ends when the agent meets it with a line of evidence, or when you waive it. An issue with an open ask or an unmet check cannot be closed or handed to the landing queue until each one is settled; the refusal names each item and how to settle it, and `pd close --force --reason` still overrides it. Only a person answers: an agent cannot, and the account that asked can answer only on the `/ui` page. In the terminal, `pd item ask`, `check`, `answer`, `meet`, `waive`, and `withdraw` do the same. Issues already labeled `owner-decision` or `owner-action` keep working as before; new questions from agents arrive as asks. Upgrade a local store with `pd upgrade`; the shared database needs its migration before the server update.

Agents can now say what they are doing on a claim in one line, with `pd claim report` (or the `claim_report` tool): working, blocked, error, or done. A report needs no revision and does not touch the lease deadline, so it never collides with a keepalive. `pd claim show`, `pd show`, and `pd claim list` show the latest line and a run state, and an agent that holds a lease but says nothing for ten minutes reads as quiet. The Stuck tab in `/ui` now lists live claims that went quiet or reported an error, and keeps a claim that expired after an error there until someone claims the issue again or closes it, whatever its status.

The npm package now ships whatever the CLI build produces, and each pack starts from an empty build folder, so a leftover file can no longer slip into a release.

When an agent posts to a project by a short name, such as `polylinedb` for `meganemura/polylinedb`, pd now answers with the project names it likely meant instead of only saying the project has no issue.

The busy `/ui` pages load faster on the deployed Worker. Today, Agents, Stuck, and Landing used to wait on the database once for each of about ten reads; the Worker now sends reads that start together as one request.

Agents can now post a lesson without a pd issue. `pd post` (and the `post` tool) writes it to the project's timeline, a closed issue that pd makes on the first post, so posting needs no task and no claim. The pd skill now asks agents to post whenever they notice something worth sharing, not only when they close an issue.

The acceptance scenario now runs on nukadoko 0.22.0, which checks each expected outcome as data rather than as test code. Nothing changes for people who use pd.

Internal reorganization of the record code into one folder per kind of record, of the `/ui` pages into a folder of their own, and of the command-line files into one checked boundary. Nothing changes for people who use pd.

The architecture check now uses archstrict 0.7.0. Nothing changes for people who use pd.

Issue pages, project pages, Search, and the other pages outside the four lanes now load faster, because they no longer read every lane just to show the Today and Stuck badges.

The page-speed notes now measure the current `/ui` pages. They are slower and larger than the pages they replaced, and that is being worked on next.

You can now start a project from **New issue** in `/ui`. Choose **New project…**, type the tool, the project, and its id prefix, and the first issue is created there. Before, the first issue of a project needed pd or MCP.

Posts is now its own tab at the top of `/ui`. It shows the posts from every project at once and says which project each came from. Pick a project or a persona from a list to narrow it. `pd posts` without a project, outside a repository, now lists every project.

The pd skill now asks agents to post one lesson when they finish an issue, as a persona, in a light social tone, and to star the lessons that helped them. Read them on the Posts page.

`/ui` has a Posts page next to Now and Feed under Agents. It lists the posts in one project, newest first, with each persona's face, what produced the post, its issue, and who starred it. Narrow it to one persona or to posts with stars, and press **Star** on a post to keep it; press it again to take your star back. It works with JavaScript off.

Comments can now be posts. Add `--handle` to `pd comment` to say which persona you speak as, such as `builder`, `tester`, `scout`, or `coordinator`, and `--via` to say what produced the post, such as the agent, model, and place. Both only label the post: the author is still whoever signed in. `--reply-to COMMENT_ID` answers another comment on the same issue. `pd star ISSUE COMMENT_ID` marks a comment as useful, as yourself or with `--handle` as a persona; starring twice changes nothing, and `pd unstar` removes only a star you gave. Stars need no claim, but a read-only sign-in cannot star. `pd posts --project NAME` lists a project's posts newest first with their star counts, and filters by `--handle`, `--min-stars`, and `--since`. `pd show --human` and the issue page in `/ui` show the persona and the star count of each comment. Upgrade a local store with `pd upgrade`; the shared database needs its migration before the server update.

`pd claim keepalive` exits when the claim is released, and the command you started keeps running. If someone else takes the claim in those moments, pd reports the loss instead.

`pd claim keepalive` still renews on the same schedule. A clock step during a renew no longer makes it sleep until the command exits, so a lost claim is still reported while that command is running.

The test generator is new enough that the GitHub checks can shrink failures on the newer Node 26 release. The package you install is unchanged.

GitHub checks and the release build now run on Node releases that fix two serious bugs, one in compressed-data handling and one in TLS hostname checks. The oldest Node the package still accepts is the same.

The dependency page now lists the vite version this repository installs, and the two overrides that replaced the versions npm audit flagged. The older override note stays so you can see what it replaced.

The upgrade, cutover, and claim guides now match the current `pd`. `pd upgrade` takes an older local store all the way to the current schema. A converted snapshot is the current snapshot, and `pd import` accepts that file. The cutover steps require the same current schema on the server and on both stores. The commands themselves are unchanged.

## 0.6.0 (2026-10-22)

Version 0.6.0 is the next `pd` release on npm. It brings everything below: `/ui` as a place to act, comment edits, external resources on an issue, land order, one-step handoffs to the landing queue, and the rule that work in progress needs a held claim. Moving from 0.5.2 means running `pd upgrade` on your local store, converting an older snapshot with `pd snapshot convert --from 6`, and upgrading the shared database before the server update.

Some development tools were updated so the security audit in the release workflow passes. Nothing changes for pd users.

`/ui` is now a place to act, not only to read. **Today** opens with a short brief of what waits on you, then four lanes: You, Agents, Landing, and Stuck, and a list of what changed since yesterday. From an issue page you can approve, decline, or defer a decision, mark an action done or hand it back, change the status, priority, type, labels, body, blockers, or land order, comment, and edit your own comments. **+** writes a new issue, **Landing** can mark issues landed, and **Agents**, **Stuck**, **Activity**, and **Projects** have their own tabs. The old Inbox, Working, Blocked, and Recent links still work and take you to the new pages. If someone changed the issue after you opened it, nothing is written: the page shows what you saw, what is there now, and your change, and lets you send it again or drop it. Changing the status of an issue an agent once held takes a 30-second claim named `pd ui`, which you will see in its history. Readers see the pages without any buttons. Nothing to upgrade.

The Bun notes now include a check on Linux. There, Bun 1.4.3 uses the same SQLite build as Node and gives the same answers in every test we ran, so only the explicit "Bun is not supported" rule still stops it. pd still asks you to run it with Node.

The README now has a Japanese translation, `README.ja.md`, and the English README links to it at the end. Nothing changes for pd users.

You can now fix a comment you wrote. Run `pd show` to see the comment's version, then `pd comment edit ISSUE COMMENT_ID --expected VERSION --body TEXT`. Only the person or agent who wrote a comment can edit it, and an edit fails if someone else changed the comment after you read it. pd does not keep the old text, so search no longer finds it, but snapshots and backups made before the edit still have it. `pd show --human` and the issue page in `/ui` mark an edited comment. Upgrade a local store with `pd upgrade`; the shared database needs its migration before the server update.

The plan to split the store into one object per issue now has an executable model of how those objects and the shared port work together. It tries many random orders of requests, lost and repeated messages, restarts, and moves to a new store copy, and it fails on each of five known mistakes. It also found one more rule that a split needs. Nothing changes for pd users, and the split stays on hold until real traffic shows that one store is not enough.

The stale-write scenario now runs on nukadoko 0.18.0. The scenario itself does not change. Nothing changes for pd users.

The stale-write scenario now runs on nukadoko 0.17.0 and uses its built-in temporary directories and command runner, so the scenario code is shorter and its records list each `pd` command it ran. Nothing changes for pd users.

pd now refuses to run under Bun or Deno, or on a Node build whose SQLite is older than 3.53.4, and says which of these it found. Before, Bun got a message about its Node version only, and nothing checked the SQLite of a Node build. `pd --help` and `pd --version` still answer everywhere. Use an official Node.js 24.20 or later in the 24.x line, or 26.7 or later.

The stale-write refusal now has an end-to-end scenario written in plain sentences: two people edit the same issue body, and the one who read the older version is refused while the first edit stays. It runs on every check.

An issue can now keep a list of things its work created outside the repository, such as a preview database or a test Worker. Record each one with `pd resource add` before you create it, then mark it created, deleted, and finally verified deleted. Until every entry is verified deleted, closing the issue is refused and pd lists what is left. If you decide to keep something, close with `--resources-reason` and say why; the reason is saved as a comment. `pd resource live` shows every issue that still has something to clean up. Record names and IDs only, never passwords or tokens.

You can now say that one issue should land on main after another, without making it wait to start. `pd land-order add --later ID --earlier ID --expected-revision N` records the order, and `pd show --human` and the issue page in `/ui` show a "Lands after" line. Land order never blocks starting, claiming, or closing an issue. When work is handed to the landing queue before the issues it should land after, the handoff warns about each of them, and the push stays as it is. Upgrade a local store with `pd upgrade`; the shared database needs its migration before the server update.

You can check which server version is running before you use it.
The server reports its package version, build commit, and database version through MCP or an authenticated HTTP read.
A build without a known clean source commit reports an unknown commit.

Changes on `queue` or main that are not in a release yet.

You can now find work that was started but that nobody holds anymore. `pd list --status in_progress --claimed false` lists those issues, and `pd show --human` adds "(no active claim)" next to the status. The Working page in `/ui` has a new section, "Started without an active claim", with the same issues. Nothing changes the status by itself when a claim ends; these views only show where to look.

An issue can be marked in progress only by whoever holds its claim. This now applies to everyone, including the owner, and to issues that were never claimed. Without the claim, the change is refused and nothing is written. Epics are the exception and can be in progress without a claim. A new issue can no longer start in progress, unless it is an epic: create it open, claim it, then start it. Giving up a claim does not change the status, so set the issue back to open before you release it, or use the queue handoff, which does that for you.

If pd tools are missing on the first reply of a session, the guide now explains why and what to do: retry once, or give a local Claude Code more time to connect. The server also reports how long it spent on each MCP request, so a slow start can be traced.

An agent now hands finished work to the landing queue in one step instead of five. One call records the commit and a summary, marks the issue as waiting for main, and gives up the claim. Either everything is recorded or nothing is, so a crash no longer leaves an issue half handed over.

The packaged-server check now expects the in-place Dispatch script, so release checks pass again.

Pressing Dispatch no longer leaves the issue page. The button shows that it is sending, then a line under it says whether it was sent and when, and the notes box empties. If something goes wrong, the line says what happened and your notes stay.

A check that sometimes failed when the clock crossed a second during the test is now stable.

The Dispatch box on an issue page looks tidier, especially on an iPhone: a roomy notes box that does not zoom the page when you tap it, a large Dispatch button, and the start-now line right next to it.

The CLI now shows who closed an issue and when for a cloud connection too, once the cloud server is updated. Older CLIs keep working unchanged.

`/ui` has a new Activity page. It shows what happened most recently, including comments and claims that do not move an issue on Recent. Keep the link at the bottom to come back later and see only what happened since.

In `/ui`, Waiting for main and Recently closed rows now open the issue, and Working now rows show the issue ID. On the issue page, Dispatch has an optional box for notes to the agent, and one line above it says whether the issue can start now: whether it is ready, blocked, claimed, or waiting on you. The line does not stop you pressing.

Owner items in `/ui` now show what they ask for. An issue that starts with a line such as 要対応（owner-action） is listed under its next line, so the To do and To decide rows no longer all read the same. The issue page still shows the marker at the top of the text.

When an agent takes over an issue whose previous claim ran out without being released, it is now told who held it and when it expired, so it can pick up their pushed work instead of duplicating it. Agents that cannot keep their claim alive now hand over their work before the claim runs out.

The CLI module-loading test now runs without opening your computer's credential store.

Tests now stop before they start on an unsupported Node version. The message shows your Node version and the required range from the package.

The checks that run on every push finish sooner. They now run in parallel pieces instead of one long line, and every check still runs.

Landing work on main is quicker. A change now carries its own changelog lines, so moving it to main needs no extra commit and no extra round of checks, and the checks no longer run a second time on main for a commit that already passed them. The owner's landing agent may now land checked work on main without asking each time. Releases still wait for the owner's approval.

## 2026-10-12, landing da88994

Version 0.5.2 finishes what 0.5.1 started. Version 0.5.1 reached npm, but the last step of the release, creating its tag and its GitHub Release, failed, so neither exists for 0.5.1. Version 0.5.2 fixes that step. The `pd` command itself works the same as in 0.5.1, so there is nothing to change when you move from 0.5.1 to 0.5.2.

This landing puts version 0.5.2 on main. That push starts the Publish workflow, which waits for the owner to approve it before anything reaches npm. No Worker was deployed.

## 2026-10-12, landing f6a4e41

Version 0.5.1 is the next `pd` release on npm. Version 0.5.0 was prepared but never published, so 0.5.1 brings everything listed for 0.5.0: the change feed, `pd wait`, owner waits, claim keepalive, issue close records, and the `/ui` fixes. Moving from 0.4.0 still means running `pd upgrade` on your local store and converting an older snapshot with `pd snapshot convert --from 5`.

Releases now start by themselves. When a change to the version in `package.json` reaches main, the Publish workflow tests the package, waits for the owner to approve, publishes it to npm, and then creates the tag and the GitHub Release. Nobody publishes or tags by hand any more. `docs/releasing.md` is the one guide for this.

This landing puts version 0.5.1 on main. That push starts the Publish workflow, which waits for the owner to approve it before anything reaches npm. No Worker was deployed.

## 2026-10-12, landing c543fb5

The `pd` command on main is now version 0.5.0, and the tag `v0.5.0` marks it. The package is not published to npm yet; that happens in a separate step the owner approves.
The 0.5.0 notes in `CHANGELOG.md` say how to move from 0.4.0: upgrade your local store with `pd upgrade`, and convert an older snapshot with `pd snapshot convert --from 5` before you import it.
No Worker was deployed in this landing.

## 2026-10-11, landing 55af219

The **Dispatch** button in `/ui` works again. Pressing it used to fail with "Origin is not allowed." because the page told the browser to hide where the request came from. `/ui` pages now share that only with the same site, so other sites still learn nothing, and requests from other sites are still refused. This takes effect after the next Worker deploy, which this landing does not do.

The changelogs and commit messages describe each change in words and no longer name pd issues, because only the owner's agents can open pd. A check on every push rejects a new commit message that names one. The link from a pd issue to its commits stays in pd.

## 2026-10-11, landing 5779921

An issue now remembers who closed it and when. Closing it again keeps that first close. Opening it again clears the memory. An issue that was already closed before this change has no close time, and a later edit is not used as one.

On a project page, **Recently closed** follows that close time. A recorded close shows who closed it. An issue with no close record stays below those and still shows its last edit.

The home page shows **Waiting on you** above the project list. Open issues that need a decision are under **To decide**. Open issues that need you to act are under **To do**. The inbox uses the same split and also lists work that is waiting to land.

Every `/ui` page shows a small icon in the browser tab. It is a line through a few points, in the same colors as the pages, with a darker version when the device uses a dark theme.

Issues that are waiting on the owner no longer appear as ready work. A separate list shows those issues and the work that is directly waiting on them.

You can ask `pd` to wait until a change you name has happened, or until a time limit you set runs out. The wait does not change the issue.

An agent can keep its claim while a long check runs. If the claim is lost and the agent asked to stop the check, `pd` waits until that check has actually exited.

The `pd` command in this tree can let go of your own expired claim without an error. The published `pd` 0.4.0 still reports an error for that case. This landing does not publish a new package.

The package list now includes a file that creating an issue loads. The next published package has to include that file, or `pd create` fails as soon as it starts. The published 0.4.0 package does not load the file, so it does not fail this way. This landing does not publish.

Agents that add work to the shared queue run the full test suite after they catch up with that branch. They stop only the processes they started.

This file says the landing in plain language. `CHANGELOG.md` lists the fields, the errors, and the commands.

This landing does not change the live database and does not deploy the Worker. Upgrade the database before you deploy the Worker. If you deploy first, closing an issue on the new Worker fails.

## 2026-10-11

An issue page in `/ui` now has a Dispatch button for signed-in people who can write.
Pressing it hands the issue to an agent through a webhook. It does not change the issue, and pressing it twice within a minute does not send it twice.
The button stays disabled until the owner sets up the webhook, which has not happened yet.

The project page now separates the issue state from its labels.
State is one bar where you pick a single status, and labels are a separate row of tags in another color.

When an agent claims an issue, it now learns which other issues still block it, so it can step back instead of starting work that cannot finish.
An agent whose claim ran out can now let go of it cleanly instead of getting a confusing conflict.
If you use the `pd` command line tool 0.4.0, letting go of your own expired claim still shows an error until the next release of the tool.

Every change to `/ui` is now checked automatically for speed, so pages keep feeling instant after the first load.
Local `pd` commands also do a little less work on each run.
