---
"@loopress/wordpress-plugin": patch
---

The options route leaves the Additional CSS post id (`custom_css_post_id`) out of the `theme_mods_*` it returns, and a write keeps the site's own value. An id copied from another site could point to a page, which WordPress then printed as CSS and overwrote on the next save of Additional CSS.
