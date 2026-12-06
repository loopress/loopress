---
"@loopress/mcp": patch
---

The MCP server instructions now say which resource fits which need (a dynamic block for markup in a template, a hook for behaviour, `api/` for data, `apps/` for interactive UI). Applying a push from the MCP server no longer fails with "Working directory is too large to snapshot" on a git project with large gitignored folders: files ignored by git are left out of the snapshot.
