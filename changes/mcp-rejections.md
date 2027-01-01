## People

Operators can distinguish malformed MCP requests from tool errors without collecting request contents.

## Agents

The Worker emits mcp_request_rejected with a fixed reason for HTTP 400 before dispatch. It records no caller, method, argument, request ID or header value. Check tool errors separately in JSON-RPC responses.
