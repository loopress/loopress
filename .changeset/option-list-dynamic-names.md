---
"@loopress/wordpress-plugin": minor
"@loopress/mcp": patch
---

`lps option list` finds the plugin behind more options, about 5 times faster: it now also attributes names a plugin builds at run time (a `sprintf()` template, a concatenated prefix, or a prefix its other options share) as guesses, and reads each plugin file once instead of once per option name.
