---
"@loopress/cli": patch
---

`lps diff` now skips a resource the project doesn't use, the same way `lps push` reports it as "not configured, skipped". A project without `composer.json` or a `menus/` directory no longer sees the site's Composer files or menu locations as removed, so `lps push` followed by `lps diff` is clean on a fresh site.
