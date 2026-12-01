---
"@loopress/cli": minor
---

Every `rm` (`cpt`, `taxonomy`, `meta`, `role`, `pattern`, `api`, `hook`, `block`, `snippet`, `option` and `app`) now saves a snapshot of what it deletes before deleting it, so `lps <resource> rollback` puts it back, including an object that has no file in your repo. The command prints `Undo with lps <resource> rollback.` once it is done. A `--dry-run` saves nothing, and an `rm` stops without deleting when the site's state cannot be read.
