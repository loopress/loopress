---
"@loopress/cli": patch
---

`lps pull` no longer rewrites a menu file that `lps diff` reads as in sync, such as one that still holds an old `"warnings"` key or a hand-written custom item.
