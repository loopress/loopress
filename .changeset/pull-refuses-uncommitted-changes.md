---
"@loopress/cli": minor
---

A pull now refuses to overwrite or delete local files that have uncommitted changes in Git. It names them and stops before writing anything, so work Git cannot bring back is never lost silently. Commit or stash the files, or pass `--overwrite` to replace them. `--dry-run` lists what would be refused, outside a Git repository nothing is checked (a notice says so), and the MCP pull tools take an `overwrite` option too.
