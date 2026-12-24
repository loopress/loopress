---
"@loopress/wordpress-plugin": minor
---

The profile log says what failed and where: each line lists the errors of its request with their type, file and line in your repository (`TypeError, api/catalog.php:42`), never their message. A request where a hook or a block threw is now logged even when the page answers 200, at most once a minute per file. The **Performance** tab sums them up in a new **Errors** table.
