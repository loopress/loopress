---
"@loopress/cli": patch
---

`lps validate` now refuses a hook file named `index.php` (`hooks/index.php`, `hooks/content/index.php`), as the site already did on push. It says why: WordPress keeps `index.php` as the directory guard and would never load the hook.
