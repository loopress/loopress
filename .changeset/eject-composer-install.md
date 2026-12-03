---
"@loopress/cli": minor
---

`lps eject` now runs `composer install --no-dev --optimize-autoloader` in the plugin folder when the project has Composer libraries and `composer` is on the PATH, so `vendor/` is ready before you zip the plugin. If Composer is missing or the install fails, the files stay written and the command prints the manual step and still succeeds. `--dry-run` lists the step without running it. Composer reaches Packagist, so an eject of a project with libraries needs the network.
