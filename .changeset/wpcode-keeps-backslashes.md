---
"@loopress/wordpress-plugin": patch
---

Snippets pushed to WPCode keep their backslashes. Every backslash was removed from the code (`\d+` in a regex, `App\Models\User`), on a create and on an update. Push your WPCode snippets again to repair them. Tags holding an `&` are also read back as typed.
