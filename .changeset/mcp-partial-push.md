---
"@loopress/mcp": patch
---

A push that stops partway now usually tells the agent what reached the site, what failed and which snapshot undoes it (`partialPush`), as `lps <resource> push --json` already does. The server's instructions no longer say that apps cannot be rolled back.
