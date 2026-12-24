---
"@loopress/cli": patch
---

`lps pull` and `lps composer pull` no longer fail with "composer.json not found" on a site with `DISALLOW_FILE_MODS`: such a site has no Composer dependencies to pull.
