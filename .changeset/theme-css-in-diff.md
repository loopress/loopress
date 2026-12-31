---
"@loopress/cli": patch
"@loopress/mcp": patch
---

`lps diff` and `lps theme child diff` now compare the theme CSS with the site, under the `css` name: a stylesheet that differs is reported as drift instead of "Everything is in sync.".
