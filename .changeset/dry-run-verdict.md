---
"@loopress/cli": patch
---

`lps push --dry-run` no longer says that every resource would push when the site already holds everything: a step with nothing to write says "nothing to push", and the summary says everything is in sync, or names the steps that would write.
