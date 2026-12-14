---
"@loopress/mcp": patch
---

A mutating MCP tool now refuses, at the dry run, a `path` argument or a `loopress.json` resource directory (or `rootDir`) that resolves outside the working directory, symlinks followed. The private copy cannot freeze those, so they could be read differently when the change is applied. The error names the path and says to run that change with `lps`.
