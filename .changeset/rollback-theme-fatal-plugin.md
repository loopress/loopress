---
"@loopress/wordpress-plugin": minor
---

The routes `lps theme child rollback` uses can run without loading the child theme, so a PHP fatal error in its `functions.php` no longer blocks the rollback. The plugin also tells `lps doctor` when the parent of the active child theme is not installed.
