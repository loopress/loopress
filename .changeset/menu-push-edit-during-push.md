---
"@loopress/cli": patch
---

`lps menu push` no longer overwrites a menu edited on the site while the push runs. Each menu is compared, right before its write, with the menu the push read when it started and saved for `lps menu rollback`: one that changed in between fails with "changed while this push ran" and is not written, the others are. Before, an edit landing after the push started was taken as the new base and overwritten, and no rollback snapshot held it. `--overwrite` skips the comparison.
