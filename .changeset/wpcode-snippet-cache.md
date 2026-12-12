---
"@loopress/wordpress-plugin": patch
---

With WPCode, a pushed snippet now runs, and a deactivated or removed one stops: WPCode runs snippets from a cache only its own editor rebuilt, so the site kept running the snippets it had before the push. Every snippet write rebuilds it now. A snippet description keeps its HTML, line breaks and `%xx` sequences, stored as WPCode's own editor stores the note. A snippet in a WPCode location Loopress has no name for (before the content, a WooCommerce hook...) is now reported with that location instead of the type's default one.
