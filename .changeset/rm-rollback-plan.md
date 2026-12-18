---
"@loopress/cli": patch
---

Every `rm` and `rollback` command now decides what it deletes, restores, asks and refuses in one shared plan before it writes anything. Messages, prompts, JSON output and exit codes are unchanged.
