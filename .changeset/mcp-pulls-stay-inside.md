---
"@loopress/mcp": patch
---

The pull tools (`pull`, `option_pull`, `acf_pull`, `app_pull`, `theme_pull`, `plugin_pull`, `composer_pull` and the other `_pull` tools) now refuse a `path`, or a `rootDir` or resource directory in `loopress.json`, that resolves outside the working directory (symlinks followed), and a symlink pointing outside among the files they write. The pull of one resource only checks what that resource writes. Run such a pull with `lps`.
