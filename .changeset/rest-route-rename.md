---
"@loopress/cli": minor
"@loopress/mcp": minor
---

REST routes are now named after WordPress's own word. `lps api` becomes `lps route` (`lps route push`, `pull`, `list`, `diff`, `rm`, `rollback`), `--only api` and `--skip api` become `route`, the `loopress.json` key `apiDir` becomes `routeDir`, its default directory `api/` becomes `routes/`, and the MCP tools `api_*` become `route_*`. The old command, flag value, key and an existing `api/` directory are still read with a warning, and will be removed at 1.0. Rename them now: `git mv api routes`, and `apiDir` to `routeDir` in `loopress.json`.
