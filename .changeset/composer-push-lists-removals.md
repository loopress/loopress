---
"@loopress/cli": patch
"@loopress/wordpress-plugin": patch
---

`lps composer push` lists the libraries it will remove from the site, in a dry run too, and asks for confirmation (or `--yes`) before removing any. A `composer.json` with no `require` key while the site has libraries is refused, so a misspelled `require` no longer wipes them all. On a local environment, `require-dev` is now kept as `require-dev` on the site instead of being merged into `require`, so a pull no longer moves it.
