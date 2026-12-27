---
"@loopress/cli": patch
---

`lps validate` and `lps menu push` refuse a menu `slug` WordPress would store differently (`Up-Case` becomes `up-case`) and name the one to write. Before, the push passed and the next pull wrote a second file for the same menu.
