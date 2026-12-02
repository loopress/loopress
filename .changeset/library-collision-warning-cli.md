---
"@loopress/cli": minor
---

`lps composer push` and `lps doctor` warn when another plugin's copy of a library of your `composer.json` answers first on the site, naming the plugin, its version and yours. A warning only: the push succeeds and the doctor check never fails the run. `lps composer push --json` reports them in a new `collisions` field.
