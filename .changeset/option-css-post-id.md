---
"@loopress/cli": patch
"@loopress/wordpress-plugin": patch
---

`lps option push` and `lps option rollback` no longer copy the Additional CSS post id (`custom_css_post_id`) from `theme_mods_*` to a site: on a site where that id is a page, WordPress printed the page as CSS and overwrote it on the next save of Additional CSS. Pulled files leave the id out, and `lps option diff` ignores it in older files.
