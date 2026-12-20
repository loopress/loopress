---
"@loopress/cli": patch
"@loopress/mcp": patch
---

Help texts and messages use the project's words: "page" instead of "static page", "Environment by name" for `--env`, "outside change check" instead of "drift check". The CLI reads the new `changedOutside` field of the plugin's push log and falls back to `drift`.
