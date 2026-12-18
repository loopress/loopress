---
"@loopress/cli": minor
---

A pull no longer stops on a local file it would remove because the site no longer has its object when that file holds uncommitted changes (or, outside Git, on any such file): it keeps the file, prints `Kept <file>: uncommitted local changes, run with --overwrite to remove it.`, lists it under `kept` in `--json`, and goes on. `--overwrite` removes it. The aggregate `lps pull`, `lps block pull` and `lps app pull` still refuse it for now. `lps option pull` now removes a tracked option's file only when the site had that option at the last pull, push or `option add` from this machine: an option the site never had is kept and listed as not on the site yet. `lps composer pull`, `lps plugin pull`, `lps theme version pull`, `lps theme style pull` and `lps option pull` now refuse an uncommitted file they would change before writing anything.
