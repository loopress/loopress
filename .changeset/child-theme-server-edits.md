---
"@loopress/cli": minor
"@loopress/mcp": minor
---

`lps theme child push` no longer deletes or overwrites what was changed on the server. When a file of the child theme was added, edited or deleted there since the last push, it stops before writing and names each file. `--overwrite` goes on, after saving the added and edited files in the snapshot, so `lps theme child rollback` puts them back. The dry run, `lps theme child diff` and `lps diff` show these files. The MCP tool `theme_child_push` takes `overwrite` too. Needs the matching Loopress Full: with an older one, the CLI warns that it cannot check.
