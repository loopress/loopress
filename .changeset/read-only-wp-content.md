---
"@loopress/wordpress-plugin": patch
---

On a host that keeps `wp-content/` read-only, reading the Composer dependencies no longer fails with a server error. Uninstalling the plugin also removes its hourly scheduled event.
