---
"@loopress/wordpress-plugin": patch
---

An ACF file that ACF cannot read (`fields` that is not a list of fields, `labels` set to `null`...) no longer stops `lps acf pull`, `diff` and `push` with a critical error, and is never saved: some of them stopped every page of the site. The push names the setting to fix and goes on with the other files.
