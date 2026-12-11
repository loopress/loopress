---
"@loopress/cli": patch
"@loopress/wordpress-plugin": patch
"@loopress/mcp": patch
---

A function declared outside the class in a hook or route file, or a named function in a block's `render.php`, is now refused at push, with a message saying to make it a method. Either one could make every request (or every page using the block twice) a fatal "Cannot redeclare" that the CLI could not undo.

The plugin also checks the body of a bracketed `namespace App { ... }` for code that runs at load time, as the CLI already did, and both refuse a `declare(...) { ... }` block, whose body runs at load time too.
