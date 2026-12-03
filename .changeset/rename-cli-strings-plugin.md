---
"@loopress/wordpress-plugin": patch
---

`GET loopress/v1/capabilities` now lists the same features under `resources` and `modules`; `modules` will be dropped in a later release. The environment token field in Settings → Console and its error messages say "environment token" ("This is not an environment token", "revoked or rotated"), a failed Composer run answers "Composer push failed." and the log of a file loaded without an ABSPATH guard says "pushed outside".
