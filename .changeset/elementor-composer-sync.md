---
"@loopress/wordpress-plugin": patch
---

`lps plugin push --force` takes over Elementor on the first run when the Hello Elementor theme is active: the sync loads Composer's `InstalledVersions` class from its own copy before running, instead of from Elementor's autoloader, whose folder Composer was replacing.
