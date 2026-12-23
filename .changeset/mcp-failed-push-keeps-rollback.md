---
"@loopress/mcp": patch
---

A push, rm or rollback tool call that fails partway now keeps what the command wrote in the project, its rollback point under `.loopress/` included. Before, the items it had already written to the site could not be rolled back from the project. When a file cannot be copied back because the project changed meanwhile, the project's files are left as they are, the old name of a renamed file included, and the result names the folder that still holds the command's output (`writebackSnapshot`).
