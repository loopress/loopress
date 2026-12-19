---
"@loopress/cli": patch
---

`route` and `hook` pushes now write through the shared apply step, with their single batch request as one write of the plan. The files the site already holds are still left out and counted, `--no-prune` and the prune confirmation are unchanged. A batch the site refuses still leaves it untouched and saves no rollback snapshot. The output is the same as before.
