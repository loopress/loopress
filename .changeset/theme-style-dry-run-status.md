---
"@loopress/cli": patch
---

`lps theme style push --dry-run` no longer says "created" on a site whose Global Styles were never customized: it prints what the push does, `unchanged` or `changed`.
