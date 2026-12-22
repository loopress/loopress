---
"@loopress/wordpress-plugin": minor
---

Times the routes, hooks, blocks and boot Loopress runs: a `Server-Timing` header on REST responses for administrators, and with `define('LOOPRESS_PROFILE', 200)` one line per slow, failed or sampled request (one in ten by default, set under Settings) in a capped `wp-content/loopress/logs/profile.php`. A new **Logs** tab sums them up and shows the end of the PHP log.
