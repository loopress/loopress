---
'@loopress/cli': minor
'@loopress/mcp': minor
---

`lps theme template` is now `lps theme child` (`push`, `list`, `diff` and `rollback`, same flags and behavior), and the MCP tools `theme_template_push`, `theme_template_list` and `theme_template_rollback` are now `theme_child_push`, `theme_child_list` and `theme_child_rollback`. The `loopress.json` key `snippetsDir` is now `snippetDir`: the old key is still read, with a warning, when `snippetDir` is absent. The documentation reference pages say pull and push instead of download, deploy and sync.
