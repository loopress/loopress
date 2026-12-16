---
"@loopress/cli": minor
---

A push no longer rewrites what the site already holds. Options, ACF objects, post types, taxonomies, post meta, roles, patterns, snippets, forms, pages, menus and Global Styles compare each item with the site first (the comparison `lps diff` uses) and skip the unchanged ones, counted in one line (`options: 12 unchanged`). A push that changed nothing saves no rollback snapshot (except `theme child push`, which always saves one), so `rollback` still undoes the last real change, and `lps push` ends with "Nothing to push, everything is in sync." when no step wrote anything.
