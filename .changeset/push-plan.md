---
"@loopress/cli": patch
---

Internal refactor: every push now decides what it creates, changes, leaves unchanged and refuses (changes made on the site outside Loopress) through one plan, with no change to its messages, output or exit codes.
