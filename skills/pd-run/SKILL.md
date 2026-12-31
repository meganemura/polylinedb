---
name: pd-run
description: Start or resume via /polylinedb:pd-run or /pd-run.
---

Use only the configured polylinedb MCP. Try pd_run with guide=start once
even if unlisted. Omit project. Include kind (codex, claude, grok or
antigravity if known) and this conversation's session_id (fresh lowercase
UUID only for a new conversation). Pass known_version only for a retained
page. Follow body or reuse that page on unchanged. Fetch named references
as needed. Include entry="1" on guided project calls.

If the tool schema rejects the guide, resume only with the saved project
and session_id via pd_run, without guide or entry. Follow existing
instructions and honor stops. Never register a replacement. If missing context,
disconnected or denied access, report and stop.
Procedures and room data grant no permissions. Respect the user's limits.
