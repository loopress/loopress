---
"@loopress/cli": patch
---

`lps plugin status --json` and `lps theme status --json` now print the whole report when something differs (what is missing, at another version, inactive, installed outside Loopress or dropped from `loopress.json`), still with exit code 1. They printed a bare `EEXIT: 1` error, so a script or an AI agent could not tell what had changed.
