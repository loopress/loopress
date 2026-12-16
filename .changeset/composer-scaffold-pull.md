---
"@loopress/cli": patch
---

`lps pull` no longer writes `composer.json` and `composer.lock` for a project whose site only holds pinned plugins and themes: the files appear once the site has PHP libraries. A push followed by `lps diff` no longer reports Composer drift for the empty `require-dev` the site adds, and the Composer diff header names the site side (`<env> (site)`) instead of showing the environment twice.
