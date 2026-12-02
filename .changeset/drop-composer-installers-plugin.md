---
"@loopress/wordpress-plugin": patch
---

A site's `composer.json` no longer requires `composer/installers` or allows it in `allow-plugins`: Composer never ran it on the server, Loopress places WordPress plugins and themes itself from `extra.installer-paths`. Both entries left by an earlier push are removed on the next one.
