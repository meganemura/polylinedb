## People

- Issues opens on one picture of the whole project. Each department has its pile of waiting issues, its workbench with the agents at work, and its pile of done ones. What waits for you stands on top. Point at a box to read its title, or open a department to read every title. The list with its filters is one press away, and a department's own page shows the same lane.

## Agents

- `/ui/projects/<project>` shows the floor to an owner who may write, once `migrations/metrics.sql` is applied. `?department=NAME` shows one department, and any other filter or `?view=list` keeps the list. An issue stands with the department it was assigned to, else with its holder's, else with the one its `role:` label names. A claimed, `in_progress` or `deferred` issue is on the bench, and without a holder it says since when it stands still, so release a claim and set the status as work stops. Done issues stay for 7 days. No stored data changes.
