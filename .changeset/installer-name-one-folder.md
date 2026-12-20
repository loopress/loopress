---
"@loopress/wordpress-plugin": patch
---

A Composer package whose `extra.installer-name` is not a single folder name (a slash, a backslash, a NUL byte, `.` or `..`) now fails the Composer run with a message naming the package, instead of installing outside the plugins folder.

A package already installed with a nested `installer-name` such as `a/b` keeps working: Composer can still update or remove it, as long as the name stays inside the plugins folder. A name that escapes it is refused.
