---
"@loopress/cli": patch
---

A pull no longer rewrites a tracked file that already says what the site says. Global Styles, menus, menu locations, ACF objects and options keep their bytes (key order, `var:preset|...` references, one-line palettes, ACF defaults left out, an option's `revision` key), `lps plugin pull` leaves `loopress.json` alone when nothing changed, and `lps pull` no longer creates empty `hooks/` and `api/` folders on a site that has none.
