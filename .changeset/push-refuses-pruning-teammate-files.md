---
"@loopress/cli": patch
---

`lps hook push` and `lps route push` no longer prune a file that was added or edited on the site since this machine last pulled or pushed, such as a teammate's push from a branch you have not merged yet. The push stops and names it, like an edited file, and `--overwrite` prunes it.
