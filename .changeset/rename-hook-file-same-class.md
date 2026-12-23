---
"@loopress/wordpress-plugin": patch
---

Renaming a hook or REST route file without renaming its class no longer fails the push with "Class ... is already declared by WordPress core or another plugin": the push prunes the old file and writes the new one in the same request.
