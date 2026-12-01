---
"@loopress/cli": patch
---

On an environment of type `production`, `lps <resource> rm` now asks "Remove from production" and a rollback asks "Roll back production" instead of "Push to production". `lps push --only snippet` (or any selection without plugins or Composer) no longer fails on an invalid `composer.json`.
