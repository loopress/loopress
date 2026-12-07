---
"@loopress/wordpress-plugin": patch
---

Front-end pages no longer run extra database queries for Loopress settings: the options the plugin reads on every request are created up front and kept in WordPress's autoload cache, and the apps folder guard is only rewritten in wp-admin once it exists.
