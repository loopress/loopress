---
"@loopress/cli": patch
---

`lps pull` no longer rewrites an option file that says `"autoload": "auto"` with the autoload WordPress chose: like `lps diff`, it reads that choice as no change.
