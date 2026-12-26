---
"@loopress/cli": patch
---

A push stops when it would bring back something deleted on the site outside Loopress since the last pull or push, and names it `(deleted on the site)`. `--overwrite` puts it back, except a page in the trash, to restore in wp-admin first. What `lps <resource> rm`, a pruning push or a rollback deleted from the same machine does not stop the next push.
