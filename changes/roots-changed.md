## People

- Changing the set of workspace folders in an MCP client no longer causes a bad request for the roots change notification.

## Agents

- Valid notifications/roots/list_changed notifications receive HTTP 202 with an empty body. The Worker stores no roots and calls no tools.
