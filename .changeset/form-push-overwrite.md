---
"@loopress/cli": patch
---

`lps form push` no longer replaces a form it just created with another file of the same push. When the id the site hands out is the one a later file claims, that file is created as its own form instead of overwriting the first, and two files holding the same id are refused before anything is written.
