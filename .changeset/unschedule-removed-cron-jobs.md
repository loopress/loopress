---
"@loopress/wordpress-plugin": patch
---

A `#[Cron]` method removed from a hook file, or a hook file removed altogether, no longer leaves its event scheduled forever: the next request unschedules it. A file that fails to load keeps its events. Uninstalling the plugin unschedules every event hook files scheduled.
