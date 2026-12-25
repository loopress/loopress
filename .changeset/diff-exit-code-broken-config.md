---
"@loopress/cli": patch
---

`lps diff` and every `lps <resource> diff` exit `2` when they could not compare at all, for example because `loopress.json` is not valid JSON. They exited `1`, which a CI drift job reads as drift.
