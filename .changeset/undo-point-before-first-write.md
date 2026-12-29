---
"@loopress/cli": minor
---

A push now saves its rollback snapshot before its first write, then completes it once the push ends. When a push is killed halfway, or the site cannot be read after it, `lps <resource> rollback` puts back the state before that push: it says the push did not finish, shows what differs and asks (`--yes` confirms). A value that is neither the one before the push nor the one it was writing needs an interactive confirmation or `--overwrite` (always `--overwrite` for changed plugins, theme versions and Composer). A push that cannot save this snapshot stops before writing anything, `--overwrite` goes on without it. A rollback cut halfway is finished by running it again, and `lps option push` is no longer refused after a rollback that restored only some of the options.
