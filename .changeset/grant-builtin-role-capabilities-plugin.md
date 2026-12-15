---
"@loopress/wordpress-plugin": minor
---

A built-in role can be granted extra capabilities from `roles/<role>.json` with `{"grant": [...]}`. They are added in memory on every request and never saved to the roles option, even when another plugin saves the roles. Replacing a built-in role is still refused.
