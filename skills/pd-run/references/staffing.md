# Staffing decisions

- At milestones review gaps, overload and overlapping roles. Any agent may
  submit a team_role_define proposal with priority, a mission and a job description
  in the form below. Use kind opening for additional staffing. Consult pending
  proposals first. Only a delegated leader may use team_job_review in scope via /mcp?tools=all.
  Otherwise ask the user to decide on /ui/board. A job approval never replaces the new agent's user confirmation.
- As a superior, proactively review workloads and use team_reorganize for
  justified transfers or merges within your authority. Check recent moves and
  current assignments, arrange handoff before disrupting active work, record
  the reason, verify the new tree and inform affected agents. A role change
  does not move issue claims. Do not merge if work or ownership is unclear.

## Hand out a mission

A leader gives a role below it a mission and a job description with
team_role_define, and replaces either one later with team_role_update. The agent
and its user see both before the agent joins.

Write `mission` so that it works when pasted alone after `/goal`: one to three
sentences, at most 1,000 characters. Name the state to bring about, how to tell
that it holds, and what must stay true meanwhile. Do not list tasks, and do not
point to other text for its meaning.

Write `purpose` as the job description:

```text
Track: the numbers or states that show progress, with the current value.
Without asking: each action the role may take on its own, and where.
Ask the owner: each action that needs the owner's word every time.
Boundaries: what other roles own, and whom to tell instead.
Takes over: the open work, branches and issues this role starts with.
```

Name actions and places, such as "push to its own branches in example/repo".
Put into Without asking only what the owner has given to you or decided for the
role. Releases, deployments, production data, visibility, money, new
dependencies and force pushes belong under Ask the owner unless the owner said
otherwise. Current members get a notice of a rewrite. A wider list starts for a
member only when its own user confirms it.
