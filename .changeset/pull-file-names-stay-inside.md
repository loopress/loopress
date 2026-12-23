---
"@loopress/cli": patch
---

Security: `pull` and `rollback` now refuse a file name sent by the site that leaves the directory they write to. A compromised site could use one to read a JSON file or write a file elsewhere on your machine.
