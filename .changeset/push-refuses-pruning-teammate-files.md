---
"@loopress/cli": patch
---

`lps hook push` and `lps route push` no longer silently prune a file that was added or edited on the site since this machine last pulled or pushed, such as a teammate's push from a branch you have not merged yet. The push names it, like an edited file, then asks for confirmation in a terminal and refuses in a non-interactive shell; `--overwrite` prunes it without asking. A file added or edited on the site while the push runs is no longer recorded as part of that push, so its rollback reports it as an outside change instead of deleting or reverting it as its own.
