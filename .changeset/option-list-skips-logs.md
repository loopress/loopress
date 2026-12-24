---
"@loopress/wordpress-plugin": patch
---

`lps option list` no longer runs out of memory on a site with a large request profiling log: the search for the plugin behind each option skips the files Loopress generates.
