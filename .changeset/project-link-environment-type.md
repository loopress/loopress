---
"@loopress/cli": patch
---

`lps project link` sends the type of each environment, so an environment with a free name such as `live` is no longer refused by Loopress. When a project or an environment cannot be linked, the others are still tried and the command now fails instead of reporting a success, also when the link is started by `lps project config`.
