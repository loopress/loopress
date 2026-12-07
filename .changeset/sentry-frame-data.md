---
"@loopress/wordpress-plugin": patch
---

Crash reports no longer include source lines or function arguments from the stack trace, and file paths are relative to the WordPress folder (the bare file name outside it), and the request URL is cut down to its path, without the host. Errors raised in a pushed API route, hook or block are never reported, only errors raised in the plugin's own code.
