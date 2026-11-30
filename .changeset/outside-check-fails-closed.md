---
"@loopress/cli": minor
---

A push now refuses when it cannot check the site for changes made outside Loopress: the site's plugin has no push log or does not report changes, or reading it fails. Update Loopress Full, or pass `--overwrite`. A site Loopress never pushed to still pushes, and `--dry-run` only warns.
