## People

- My tasks holds your own tasks: add one from the + in the header of any page, with a day if it has one, finish it with one press, and take it back from the message that follows. Overdue, today, later and undated tasks stand apart, and the menu shows how many are open.
- A task can be given to agents: choose a project, and it becomes an issue there under the same number, which an agent can start at once.
- My tasks also lists what agents wait for you to answer, apart from your own tasks and their count.
- Every page of a local store has a coloured band and the word local, so it cannot be taken for the one in the cloud.
- `pd my add` and `pd my list` do the same from a terminal, and an agent adds a task when you ask it to. No agent can change, finish or remove one.

## Agents

- `my_task_add` and `my_task_list` are new daily tools. Add a task only when the owner asks. The answer's `saved_to` names the store.
- Every other write that names an owner's task fails with `owner_task` (403). The label `my-task` cannot be added to or taken from an issue.
- Lists, search, worklists, projects, the activity page and `changes` without `issue_ids` leave these tasks out. No storage change.
