---
"@loopress/cli": patch
---

`lps init` now tells you to commit `loopress.json` and `.gitattributes` before the first `lps pull`, which refuses to run over uncommitted files. The "Take Over an Existing Site" guide follows the same sequence.
