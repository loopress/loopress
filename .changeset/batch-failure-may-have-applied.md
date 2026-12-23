---
"@loopress/cli": patch
---

`lps hook push` and `lps route push` no longer say "nothing was changed" when the batch fails with a server error, a timeout or a cut connection: the site may have applied it before failing, so the message says so and points to `lps hook diff` (or `lps route diff`). A refusal from the site (4xx) still says nothing was changed.
