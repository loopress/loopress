---
"@loopress/cli": patch
---

`lps diff` no longer reports Composer as changed when two environments differ only by their PHP patch version, Composer version or package publication times. Any other difference in `composer.json` or `composer.lock` still shows.
