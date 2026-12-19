---
"@loopress/cli": patch
---

Internal refactor: ACF, forms, options, dynamic blocks, pages and theme styles are now described once, and their diff, validation and rollback code lives with each resource, with no change to messages, JSON output or exit codes.
