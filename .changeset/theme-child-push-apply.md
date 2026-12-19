---
"@loopress/cli": patch
---

`lps theme child push` now goes through the shared push apply, and lists the templates, parts and CSS files it removes from the child theme before it writes them. `lps theme push` accepts `--overwrite` and passes it to each of its steps, like `lps push`.
