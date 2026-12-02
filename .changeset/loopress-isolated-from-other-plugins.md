---
"@loopress/wordpress-plugin": minor
---

Loopress no longer shares a library with other plugins. Every library bundled in Loopress Light and Full is now prefixed under `LoopressVendor\`, Composer included, so another plugin bundling its own copy of the same library can no longer break the site (psr/container 1.0), fail every `lps composer push` (react/promise 2.x), or take over Loopress' crash reporting (Sentry). Composer now runs on the server without plugins: Loopress places `wordpress-plugin`, `wordpress-theme` and `wordpress-muplugin` packages itself, following `extra.installer-paths`, and refuses any other Composer plugin. Breaking for a hook that used a library Loopress bundles without requiring it in its own `composer.json` (`GuzzleHttp\Psr7`, `Psr\Log`, `Symfony\Component\Filesystem`, or `Composer\Semver` in Full): that class is not found anymore, add the library to your `composer.json`.
