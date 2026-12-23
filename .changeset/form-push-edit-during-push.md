---
"@loopress/cli": patch
---

`lps form push` no longer overwrites a form edited on the site while the push runs. Each form is compared, right before its write, with the form the push read when it started and saved for `lps form rollback`: one that changed in between fails with "changed while this push ran" and is not written, the others are. Before, an edit landing after the push started was taken as the new base and overwritten, and no rollback snapshot held it. `--overwrite` skips the comparison.
