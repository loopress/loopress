---
"@loopress/cli": patch
---

Internal refactor: the command base class keeps only the command lifecycle, its site connection, pull apply, pull baseline and `rm` apply now live in their own modules, with no change to messages, JSON output or exit codes.
