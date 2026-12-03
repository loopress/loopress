---
"@loopress/cli": minor
---

Command descriptions use the Loopress vocabulary: `lps init` "Create loopress.json in the current directory", `lps project rm` "Remove projects or environments from this machine" (on a project linked to the console it now says the console project still receives reports, and where to delete it), `lps promote` "Pull every tracked resource from <from>, then push it to <to>", `lps option add` "Read a WordPress option", and `lps content copy` replaces the local environment's content. `lps plugin status`, `lps theme status`, `lps plugin push` and `lps theme version push` now report `clean` instead of `in-sync` (JSON `status` field and messages). The CLI reads the plugin's new `resources` capability list and falls back to `modules`.
