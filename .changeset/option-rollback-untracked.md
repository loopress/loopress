---
"@loopress/cli": patch
---

`lps option rollback` no longer reports an outside change for an option whose local file is gone. Rollback of options that declare `refs` is still not supported.
