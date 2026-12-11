---
"@loopress/cli": patch
---

Fixes found on real sites. The uncommitted-changes check no longer reports "Not in a Git repository" when it starts from a file such as `loopress.json`, so `lps plugin pull`, `lps theme pull` and `lps theme style pull` refuse to overwrite uncommitted files again. A pinned `secure-custom-fields` counts as an ACF provider for `lps push`. `lps theme pull`, `lps theme push` and `lps diff` skip Global Styles with a note on a classic theme or when no file is tracked. `lps menu push` skips menu locations the active theme does not register, with a warning. `lps option add page_on_front` (and `page_for_posts`, `wp_page_for_privacy_policy`) tracks the page as a path instead of a raw ID. The plugin collision message names `lps plugin push --force`. `lps pull` writes no `composer.json`, `menu-locations.json` or empty `"plugins"` entry for a site that does not use them, and `lps diff` reads a missing locations file like an empty one.
