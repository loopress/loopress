---
"@loopress/cli": patch
"@loopress/mcp": patch
---

`lps content copy` takes `--skip-unsupported` (and the `content_copy` MCP tool a `skipUnsupported` input), passed to the push it runs. Without it, a project that uses what the local site can't hold (a snippet plugin that is not active, say) now stops before the local content is replaced, instead of after, with the same message as `lps push`.
