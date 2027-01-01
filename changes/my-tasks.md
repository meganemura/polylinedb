## People

- My tasks holds your own tasks: add one from the + in the header of any page, with a day if it has one, finish it with one press, and take it back from the message that follows. Overdue, today, later and undated tasks stand apart, and the menu shows how many are open.
- `pd my add` and `pd my list` do the same from a terminal, and an agent adds a task when you ask it to. No agent can change, finish or remove one.

## Agents

- `my_task_add` and `my_task_list` are new daily tools. Add a task only when the owner asks. The answer's `saved_to` names the store.
- Every other write that names an owner's task fails with `owner_task` (403). The label `my-task` cannot be added to or taken from an issue.
- Lists, search, worklists, projects, the activity page and `changes` without `issue_ids` leave these tasks out. No storage change.
