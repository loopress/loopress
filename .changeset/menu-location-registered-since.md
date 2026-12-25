---
"@loopress/cli": patch
---

`lps push` and `lps menu push` no longer refuse `menu-locations.json` as changed outside Loopress when a hook or a theme registered a new menu location since the last push.
