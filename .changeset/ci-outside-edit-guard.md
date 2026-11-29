---
"@loopress/cli": patch
---

The outside-edit check now works from CI and on a fresh checkout. With no local pull or push to compare with, a push reads the site's push log and refuses to overwrite a resource that was changed on the site since its last push (naming the date and the Application Password of that push), unless `--overwrite` is passed. A site whose plugin predates the push log only prints a warning.
