---
"@loopress/wordpress-plugin": patch
---

The Dependencies tab is read-only again on a production site and under `DISALLOW_FILE_MODS`: the admin page now receives its flags as real booleans, so "Add a package" and "Remove" no longer show where the server refuses them, the read-only notice shows instead, and an autoload error no longer tries a repair that cannot run there.
