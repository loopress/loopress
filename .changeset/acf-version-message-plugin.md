---
"@loopress/wordpress-plugin": patch
---

`GET capabilities` reports `integrations.acfVersion`, the version of the ACF loaded on the site (null when none is), so the CLI can tell an ACF older than 6.1 from a missing one.
