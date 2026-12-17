---
"@loopress/cli": patch
---

`lps diff` and `lps validate` now report resources in the order `lps push` acts: Composer, custom post types, taxonomies, post meta, roles, ACF, REST routes, hooks, blocks, forms, patterns, templates, template parts, theme styles, pages, menus, options, then snippets. The sections of `lps diff`, the keys of `resources` in `lps diff --json` and the problems of `lps validate` follow it. Only the order changes: messages, exit codes and keys are the same.
