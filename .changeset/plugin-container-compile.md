---
"@loopress/wordpress-plugin": patch
---

Loopress Full now caches its compiled dependency container, as Light already did, instead of wiring it again by reflection on every request. Each edition gets its own cache folder, and that folder is now protected against direct HTTP requests by an `index.php` and a deny-all `.htaccess`.
