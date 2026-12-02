---
"@loopress/wordpress-plugin": minor
---

Loopress Full now detects when a library of your `composer.json` is served by another copy, usually another plugin's own unprefixed `vendor/`: your hooks and routes then run that version, not the one Composer installed. `GET loopress/v1/composer/diagnostics` lists each one in a new `collisions` field (library, class checked, file serving it, plugin and its version), and the Platform Diagnostics banner and Site Health show it as a `library_collision` issue. The check reads what PHP would load, through Composer's autoloaders, without loading any class.
