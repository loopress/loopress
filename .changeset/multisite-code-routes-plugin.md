---
"@loopress/wordpress-plugin": patch
---

On a multisite network, the routes that write code or files (hooks, API routes, the API namespace, dynamic blocks, apps, Composer, snippets, the child theme) and theme activation now require a super admin. Every site of a network shares the same `wp-content/loopress/` and themes folders. Single sites keep needing `manage_options`. `GET capabilities` reports `multisite`.
