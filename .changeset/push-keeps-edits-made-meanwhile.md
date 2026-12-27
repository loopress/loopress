---
"@loopress/cli": patch
---

`lps acf push`, `lps cpt push`, `lps taxonomy push`, `lps meta push`, `lps role push` and `lps pattern push` no longer overwrite an item edited on the site while the push runs: that item fails with "changed while this push ran", the others are written. `--overwrite` writes it anyway, as for options, menus and forms.
