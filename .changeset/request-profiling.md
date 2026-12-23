---
"@loopress/wordpress-plugin": minor
---

Times the routes, hooks, blocks and boot Loopress runs: a `Server-Timing` header on REST responses for administrators, and in Loopress Full, with `define('LOOPRESS_PROFILE', 200)` one line per slow, failed or sampled request (one in ten by default) in capped files under `wp-content/loopress/logs/`. A new **Performance** tab sums them up, ranks endpoints by their share of the SQL queries, lists the SQL queries repeated within a request and the outgoing HTTP calls per host. Its **Debug mode** times each SQL query for 15 minutes. A new **Logs** tab shows the end of the PHP log and of the profile logs.
