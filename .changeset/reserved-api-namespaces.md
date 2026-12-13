---
"@loopress/cli": minor
"@loopress/wordpress-plugin": minor
---

Breaking: `api.namespace` refuses WordPress core's namespaces (`wp/*`, `oembed/*`, `wp-site-health/*`) and one another plugin registered on the site, so your routes can no longer replace their endpoints. A site that already uses `wp/...` or `wp-site-health/...` serves its routes under the default `loopress-api/v1` after the upgrade: before upgrading, choose another namespace in `loopress.json`, update the consumers of those routes, and push.
