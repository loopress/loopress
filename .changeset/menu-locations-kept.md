---
"@loopress/cli": patch
---

On a theme with no menu location, `lps pull` no longer deletes `menus/menu-locations.json`, and `lps push` no longer announces or sends a locations file that has nothing for the active theme.
