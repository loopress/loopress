---
"@loopress/wordpress-plugin": patch
---

The notice on a screen whose settings were pushed no longer says changes are overwritten by the next push, which was not true. It now says the developer deploys those settings from the site's code, and that a change made there is shown to them at their next deployment, which stops until they decide to keep it or replace it (an item deleted there is recreated by the next deployment).
