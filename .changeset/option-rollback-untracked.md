---
"@loopress/cli": patch
---

`lps option rollback` no longer reports an outside change for an option whose local file is gone. An option that declares `refs` still needs its file.
