---
"@loopress/wordpress-plugin": patch
---

A hook, route, block render file or child theme file the plugin writes, replaces or deletes is now dropped from OPcache right away. Before, a site with OPcache revalidation delayed or off (`opcache.validate_timestamps=0`) kept running the old copy, so a removed or rolled back hook stayed live.
