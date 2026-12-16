---
"@loopress/cli": patch
---

Output now says only what happened. A pull refused because of uncommitted files no longer prints "Wrote" or "Pulled" lines first, a dry run lists each page, menu, snippet, form or ACF item once instead of both `unchanged` and `Would push`, and the plugin collision message printed by `lps push` names `lps plugin push --force`, since `lps push` has no `--force`.
