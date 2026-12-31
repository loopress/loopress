---
"@loopress/cli": patch
---

Braces now work in `environments.<name>.exclude` globs: `hooks/{a,b}.php` excludes both files. It was read literally, matched nothing, and the files reached the environment. Brackets stay literal, so `routes/[order_id].php` means that file.
