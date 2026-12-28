---
"@loopress/wordpress-plugin": patch
---

The child theme's `style.css` now loads after the parent theme's CSS, on the site and in the editor, so your rules win over the parent's at equal specificity. It used to load before, and Twenty Twenty-Five's own stylesheet won. A project that relied on the old order can look different after this update.
