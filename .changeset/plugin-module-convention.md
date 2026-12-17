---
"@loopress/wordpress-plugin": patch
---
Internal cleanup, no behavior change: every module now gets its dependencies from the plugin's container, every feature (Light included) is plugged in through its own `Feature.php`, and code comments no longer refer to past issue numbers.
