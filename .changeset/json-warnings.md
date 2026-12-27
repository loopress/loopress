---
"@loopress/cli": minor
"@loopress/mcp": minor
---

`--json` now carries the warnings a command prints in the terminal, and the reason each item of a push failed, in a `warnings` array next to the result or the error. A command that returns a list prints them on stderr instead. The MCP server passes them to the agent, in the dry run too.
