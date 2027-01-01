## People

Refreshing the weekly merged pull request counts uses fewer database writes. The last successful check still advances when nothing changed.

## Agents

A complete scan removes absent keys and updates only changed merges in the same batch as the scan timestamp. No migration is needed.
