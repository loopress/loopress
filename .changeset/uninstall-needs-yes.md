---
"@loopress/cli": patch
---

`lps plugin push`, `lps composer push` and `lps theme version push` no longer uninstall anything silently in a non-interactive shell such as CI: they now fail, naming what would be removed, until you re-run with `--yes`.
