---
"@loopress/wordpress-plugin": patch
---

`lps plugin push` and `lps plugin rollback` now delete the folder of a WordPress.org plugin or theme they uninstall: Composer used to drop it from `composer.lock` and leave its files in `wp-content/plugins`. A Composer run that drops a package from the lock but leaves its folder on disk now fails with the folder's path instead of reporting success.
