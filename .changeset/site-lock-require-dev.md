---
"@loopress/wordpress-plugin": patch
---

A Composer push now installs `require-dev` only when the site's own environment type is `local`. On any other type, including an unset one (`production`), the push is refused with a message naming the type, whatever the CLI's `loopress.json` says.
