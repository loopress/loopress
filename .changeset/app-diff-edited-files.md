---
"@loopress/cli": patch
---

`lps diff` reports an app whose files on the site are not those of its build, edited on the server or left by an interrupted push, with `intact: false`. It used to answer "in sync" while `lps app push --dry-run` had files to upload.
