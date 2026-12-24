---
"@loopress/wordpress-plugin": minor
---

Times the routes, hooks, blocks and boot Loopress runs: a `Server-Timing` header on REST responses for administrators, and in Loopress Full, one line per slow (500 ms or more), failed or sampled request in files under `wp-content/loopress/logs/`, about 20 MB at most. **This is on by default, on updated sites too.** The files stay on your server, nothing is sent. Raise the threshold, change the share of requests sampled, or turn it all off under **Settings → Request profiling**, or with `define('LOOPRESS_PROFILE', false)` in `wp-config.php`. A new **Performance** tab sums them up, ranks endpoints by their share of the SQL queries, lists the SQL queries repeated within a request and the outgoing HTTP calls per host. Its **Debug mode** times each SQL query for 15 minutes. A new **Logs** tab shows the end of the PHP log and of the profile logs.
