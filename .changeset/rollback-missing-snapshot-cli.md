---
"@loopress/cli": patch
---

`rollback` from another machine or a fresh checkout no longer restores an older snapshot when the last push could not be stored on the site (too large, or a failed upload), which undid several pushes instead of one. It now refuses and says why, `rollback --list` warns, and `--to <id>` still works.
