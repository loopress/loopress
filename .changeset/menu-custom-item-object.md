---
"@loopress/cli": patch
---

A custom menu item written with `"object": "custom"`, or without `objectSlug`, no longer shows as drift in `lps diff` after a push, and `lps menu push` no longer writes that menu again every time: a custom item has no target, so both fields read as null, as the site stores them.
