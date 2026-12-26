---
"@loopress/cli": patch
---

A deployment record now carries the Git state from before the push. Pushing a new snippet from a clean clone writes its id in the project, which was recorded as "uncommitted changes".
