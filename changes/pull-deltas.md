## People

Refreshing the weekly merged pull request counts uses fewer database writes. The last successful check still advances when nothing changed.

## Agents

A complete scan removes absent keys and updates only changed merges in the same batch as the scan timestamp. No new migration is needed. Before merged-pulls.sql is applied, the scheduler skips weekly scans and still checks individually registered pulls.
