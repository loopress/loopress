---
"@loopress/wordpress-plugin": patch
---

On a multisite network, `lps theme activate` now refuses a theme that is not enabled for the site, with a 403 and a message, like wp-admin does. The Loopress child of an enabled theme is enabled for the site when it is activated, so `lps theme activate` and `activateChildTheme` keep working.
