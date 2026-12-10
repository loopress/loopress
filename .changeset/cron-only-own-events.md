---
"@loopress/wordpress-plugin": patch
---

A `#[Cron]` with a custom `hook:` that another plugin already scheduled is no longer recorded as yours: removing the hook file or uninstalling Loopress leaves that event alone.
