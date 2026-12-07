---
"@loopress/wordpress-plugin": patch
---

When a push of API routes or hooks is interrupted while it swaps the new files in (the PHP process killed between its two renames), the `api/` or `hooks/` folder no longer stays missing until the next push: the next request restores the previous files from their `.old-*` backup and logs it.
