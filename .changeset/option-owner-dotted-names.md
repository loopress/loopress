---
"@loopress/wordpress-plugin": patch
"@loopress/cli": patch
---

`lps option list` guesses more option sources: it scans every installed plugin, active or not (an active one wins a name both hold), and the site's own code under `wp-content/loopress/` (shown as `wp-content/loopress`), reads names a plugin builds with a dot (LiteSpeed Cache's `'litespeed.' . $name`), learns a prefix held by three quarters of its options even when add-ons share it (EDD's `wpdb_edd_*` tables), and picks the longest matching plugin folder name. A plugin's folder name now counts only when its code holds an option of that group, a `%d` placeholder or an ID variable only fits a number, a few more WordPress core options are recognized, and options whose prefix several plugins merely mention (a deleted plugin's) are left blank instead of attributed to one of them.
