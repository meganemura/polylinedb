## People

- The checks for waiting on changes and watching a process are less sensitive to a busy test machine.

## Agents

- The PID test waits for a renewal before ending the watched process. The CLI timeout check allows for startup while the in-process test keeps the two-second limit.
