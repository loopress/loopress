---
"@loopress/cli": minor
---

A file named after a built-in role (`roles/administrator.json`, `editor`, `author`, `contributor`, `subscriber`) can now hold `{"grant": ["cap_a"]}` to add capabilities to that role, for example those of a custom post type. `lps validate` refuses any other key, and `grant` on a custom role. `lps role list` shows the grants.
