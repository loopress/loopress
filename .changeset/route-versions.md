---
"@loopress/wordpress-plugin": minor
"@loopress/cli": minor
---

REST routes can serve several versions of an endpoint side by side: with the default namespace, `routes/search.v2.php` answers at `/loopress-api/v2/search` while `routes/search.php` stays on v1. Files without a `.vN` suffix keep their URLs.
