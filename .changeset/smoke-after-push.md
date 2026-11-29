---
"@loopress/cli": minor
"@loopress/mcp": minor
---

New `lps smoke` command: after a push, it requests the home page and the link of every page Loopress manages, and fails on a 5xx, a WordPress critical error page or a hook that recorded a runtime error. It prints one line per URL, supports `--json`, and exits `1` on a failure. A 404 or 403 is not a failure. The MCP server gets a matching `smoke` tool.
