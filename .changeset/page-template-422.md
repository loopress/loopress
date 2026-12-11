---
"@loopress/wordpress-plugin": patch
---

Pushing a page with a template the active theme does not offer now answers 422 instead of 500, listing the available templates and, when the template exists in the inactive Loopress child theme, pointing to `activateChildTheme` and `lps theme child activate`.
