---
"@loopress/cli": patch
---

Internal refactor: menus, snippets, REST routes, hooks, post types, taxonomies, post meta, roles and patterns are now described once, and their diff, validation and rollback code lives with each resource, with no change to messages, JSON output or exit codes.
