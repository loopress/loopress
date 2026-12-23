---
"@loopress/wordpress-plugin": patch
---

A menu is found by its slug only. Pushing or removing the menu `footer` could overwrite or delete another menu named "Footer" with a different slug, because WordPress also looks menus up by name and by ID.
