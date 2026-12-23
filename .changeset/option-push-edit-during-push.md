---
"@loopress/cli": patch
---

`lps option push` no longer overwrites an option edited on the site while the push runs. Each option is compared, right before its write, with the value the push read when it started and saved for `lps option rollback`: one that changed in between fails with "changed while this push ran" and is not written, the others are. Before, an edit landing after the push started was taken as the new base and overwritten, and no rollback snapshot held it. `--overwrite` skips the comparison.
