---
"@loopress/wordpress-plugin": patch
---

A site connected to the console before an update now starts its hourly errors and performance report at the first visit to wp-admin or WP-cron run, instead of up to 13 hours later, and sends the hours its logs hold from before that first report. A site already on 2027.0.0 sends the hours its logs still hold once more, which recovers those that were never sent.
