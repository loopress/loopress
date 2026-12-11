---
"@loopress/wordpress-plugin": patch
---

`lps acf push` keeps backslashes: a field's instructions or a validation pattern such as `^\d+$`, and an ACF post type or options page description, lost a level of backslashes on every push, and `lps acf diff` hid it. Values a previous push already damaged cannot be read back from the site: `lps acf diff` now shows them as drift where your files still hold the right value, and the next push repairs them. `lps acf pull` also exports clone fields as stored (ACF Pro, SCF): a seamless clone was pulled as copies of the fields it clones, so the push of that pull deleted the clone, and a `group` clone gained copies of their sub fields.
