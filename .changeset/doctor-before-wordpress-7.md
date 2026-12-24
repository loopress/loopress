---
"@loopress/cli": patch
---

`lps doctor` no longer fails on a site that runs WordPress older than 7.0: it reported the REST API as unreachable and skipped every other check.
