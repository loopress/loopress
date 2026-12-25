---
"@loopress/cli": patch
---

`lps validate` reports a post type, taxonomy or role file named after a slug WordPress reserves (`cpt/page.json`, `taxonomies/category.json`, any `wp_` name). Before, only the push failed, after the files before it were already on the site.
