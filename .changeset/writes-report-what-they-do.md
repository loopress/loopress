---
"@loopress/cli": patch
"@loopress/wordpress-plugin": patch
---

Writes now do what they report. A page push with a template the active theme does not offer is refused before the page is created or updated. `lps snippet rollback --json` prints only its JSON on stdout, so the MCP `snippet_rollback` tool works, and `restored.removed` lists only what was deleted. `lps content copy` reads every post and term from the source before emptying the local site, and refuses a source that is the same site as `local`. `lps diff` is clean after `lps pull` when the site's `composer.json` holds the plugins a plugin push wrote. On Loopress Light, `lps push --skip-unsupported` skips a missing ACF instead of failing on it, and the hint says to install it in wp-admin.
