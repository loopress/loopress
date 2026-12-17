---
"@loopress/cli": patch
---

Internal refactor: the deployment record of `lps push` and the drift report of `lps diff` now go through one module, with no change to their messages, output or exit codes.
