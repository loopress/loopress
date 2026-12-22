---
"@loopress/wordpress-plugin": minor
---

Times the routes, hooks, blocks and boot Loopress runs: a `Server-Timing` header on REST responses for administrators, and one log line per slow request with `define('LOOPRESS_PROFILE', 200)`. A new **Logs** tab shows the end of the PHP log and sums up the slow requests.
