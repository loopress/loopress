---
"@loopress/cli": patch
---

A push now names what it leaves on the site because its file was deleted (post types, taxonomies, post meta, roles, patterns, pages, blocks, forms, menus and ACF objects), and `lps diff` still compares a resource whose last file was removed. `lps push` in a folder with nothing to push says so, and `rm --dry-run` fails on an item the site does not hold, like the real run.
