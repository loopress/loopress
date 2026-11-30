---
"@loopress/cli": minor
---

`lps snippet push` no longer deletes the site snippets that have no local file (a snippet created in wp-admin, for instance). It leaves them in place and names them, and `--prune` deletes them, like `lps plugin push --prune`. The top-level `lps push` and the MCP `snippet_push` tool follow: the MCP tool takes `prune` instead of `noPrune`. `--no-prune` is still accepted.
