---
"@loopress/cli": minor
"@loopress/mcp": minor
---

New `lps measure <route>` command and `measure` MCP tool: time a REST route now, with its status, number of SQL queries, median and slowest time, and the time and queries of each piece of code Loopress runs. Run it before and after a fix to check that it worked. It only sends `GET` requests, follows no redirect, and needs no Loopress account.
