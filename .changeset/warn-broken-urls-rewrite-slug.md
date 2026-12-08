---
"@loopress/cli": minor
"@loopress/mcp": minor
---

`lps cpt push` and `lps taxonomy push` now warn when a changed `rewrite.slug` makes the old URL prefix return a 404, with one line per lost path (`/books/ will return 404 after this push`) and a link to the new "Redirects after a rename" recipe. It is a warning only, shown on `--dry-run` too, and the paths are listed as `brokenUrls` in the `--json` output.
