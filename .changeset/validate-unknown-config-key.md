---
"@loopress/cli": patch
---

`lps validate` warns about a key of `loopress.json` that Loopress does not know, such as `hooksDir` instead of `hookDir`. Every command ignores it.
