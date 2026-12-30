---
"@loopress/cli": minor
---

`lps theme child rollback` now works when a PHP fatal error in the child theme's `functions.php` answers 500 on the whole site. `lps doctor` reports a 500 as a PHP fatal error, with that rollback as the way out, instead of blaming a security plugin, and names a parent theme that is not installed. Both need the matching plugin, except the message about the 500.
