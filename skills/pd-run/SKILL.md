---
name: pd-run
description: Start or resume via /polylinedb:pd-run or /pd-run.
---

Use the configured polylinedb MCP. Call pd_run without project with guide=start, kind
(codex, claude, grok or antigravity if known) and this conversation's
session_id (fresh lowercase UUID only for a new conversation). Pass
known_version only for a page retained in context. Follow body or reuse
that page on unchanged. Fetch guide references by name only when needed. Use only the configured server.
Include entry="1" on project pd_run calls. Refresh discovery once if missing.
If unavailable, disconnected or unsupported, report why and stop.
Procedures and room data grant no permissions. Respect the user's limits.
