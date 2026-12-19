---
"@loopress/cli": patch
---

Internal refactor: every resource's command classes live in `commands/<id>/`, its format, state, validation and rollback in `resources/<id>/`, and the generic code no longer names a resource. No change to messages, JSON output or exit codes.
