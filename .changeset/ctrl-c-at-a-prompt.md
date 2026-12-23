---
"@loopress/cli": patch
---

Pressing Ctrl+C at a prompt now prints `Aborted.` and exits with code 130, instead of `ExitPromptError: User force closed the prompt with SIGINT` and exit 1. A cancel is no longer sent as a crash report.
