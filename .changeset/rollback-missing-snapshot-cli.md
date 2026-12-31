---
"@loopress/cli": patch
---

`rollback` from another machine or a fresh checkout no longer restores an older snapshot when the last push was too large to be stored on the site, which undid several pushes instead of one. It now refuses and says why, `rollback --list` warns, and `--to <id>` still works.
