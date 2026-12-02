---
"@loopress/cli": patch
---

`lps composer init` writes a `composer.json` for PHP libraries only: no `composer/installers`, no `allow-plugins`, no `installer-paths`, no WPackagist repository. Its last message now points WordPress.org plugins and themes to `loopress.json`.
