---
"@loopress/mcp": patch
---

A push, rm or rollback tool call that fails partway now keeps what the command wrote in the project, its rollback point under `.loopress/` included. Before, the items it had already written to the site could not be rolled back from the project.
