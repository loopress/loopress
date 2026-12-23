---
"@loopress/cli": patch
---

`lps hook push`, `lps route push` and `lps form push` now refuse a file that is not valid UTF-8 (a latin1 `é`, for example), naming it. Before, each invalid byte was replaced with `�` in what reached the site, and `lps diff` still reported the files in sync.
