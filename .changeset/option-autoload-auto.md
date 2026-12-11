---
"@loopress/wordpress-plugin": patch
"@loopress/cli": patch
---

An option with `"autoload": "auto"`, `"auto-on"` or `"auto-off"` (what `lps option add` writes when WordPress chose the autoload itself) now leaves the autoload decision to WordPress on push (WordPress may reevaluate it when the value changes) instead of forcing an autoloaded option, and `lps diff` no longer reports it as drift. An unknown autoload value is refused with a 422.
