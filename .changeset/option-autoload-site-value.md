---
"@loopress/cli": patch
---

Rollback snapshots, rollback drift checks and `lps diff --against` now see an option's autoload as the site reports it, instead of the `auto`, `auto-on` or `auto-off` written in the tracked file. Only the comparison of your files with the site (`lps diff`, a push preview and the outside-changes check) still treats those spellings as equal to whatever WordPress decided, so a restore puts back the real value and a later change of autoload on the site is seen as drift.
