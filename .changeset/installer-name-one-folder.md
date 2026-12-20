---
"@loopress/wordpress-plugin": patch
---

A Composer package whose `extra.installer-name` is not a single folder name (a slash, a backslash, a NUL byte, `.` or `..`) now fails the Composer run with a message naming the package, instead of installing outside the plugins folder.
