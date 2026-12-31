---
"@loopress/wordpress-plugin": minor
---

A block's `view.js` can import WordPress script modules such as `@wordpress/interactivity`: the plugin declares them to WordPress. Until now the import only worked on a page where something else, often the theme's menu, loaded the same module.
