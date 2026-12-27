---
"@loopress/cli": minor
---

A misspelled key is no longer pushed without a word. An unknown key in an option or role file (`readonyl`, `capabilites`) is now refused, with the key it was likely meant to be. An unknown argument of a post type or taxonomy, and a form key close to `fields` or `settings`, are warned about and still pushed. `lps validate` and the push, dry run included, say it.
