## Decide how to finish in this project

Coordinate decisions, progress, questions and handoffs in rooms. Keep a task for
the outcome, assignee, state and acceptance checks. Link it in the room. Use the
[claim procedure](../../polylinedb/SKILL.md#claim-and-work) within this run.
No second command is required.

1. For code changes inspect the repository instructions, branch protection,
   active work and release effects. Resume the assigned worktree or start an
   isolated branch from the current project base. Never assume a staging branch.
2. Refresh the target, preserve concurrent changes and run required checks
   on the final revision. If the target moves, reconcile and recheck.
   Never force-push shared history.
3. The project agent decides whether to merge to main, open a pull request
   or leave a handoff. Respect user authorization and required reviews.
   Do not merge failing changes. Release and deployment require separate authority.
4. Verify the remote result. Report the decision, evidence and next action in
   the room. Keep unfinished tasks open. Preserve the claim proof until the
   final status write, then release it. For non-code work verify the acceptance
   checks directly. Do not repeat a successful push on resume.
