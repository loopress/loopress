---
"@loopress/cli": minor
"@loopress/mcp": minor
---

`loopress.json` is what WordPress sees (plugins, themes, their active state), `composer.json` is what your PHP code needs (libraries). A `composer.json` no longer takes over the plugins and themes of `loopress.json`: adding a library does not change how your plugins are declared. `lps plugin push` and `lps theme version push` always read `loopress.json`, `lps plugin pull` and `lps theme version pull` always write it, `lps composer push` sends the libraries only, and `lps composer pull` leaves the `wpackagist-*` entries out of `composer.json`. A `wpackagist-plugin/*` or `wpackagist-theme/*` entry in `composer.json` is now an error for `lps validate` and the push commands, and the message gives the block to paste in `loopress.json`. The `--activate` flag of `lps plugin push` (and the `activate` input of the `plugin_push` tool) is removed, `loopress.json` records the active state.
