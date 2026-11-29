---
"@loopress/wordpress-plugin": minor
---

New admin-only REST routes under `loopress/v1/snapshots` store, list, read and clear the before and after state of each push in the site's own database table (last 10 per resource, 1 MiB per snapshot, rows tied to the site URL), so a rollback and the outside-edit guard can work from CI, another machine or MCP once the CLI uses them.
