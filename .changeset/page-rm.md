---
"@loopress/cli": minor
"@loopress/mcp": minor
"@loopress/wordpress-plugin": minor
---

New `lps page rm <slug>` (and the `page_rm` MCP tool): shows the page's title and URL, warns when the front page, the posts page or a menu item points at it, saves a snapshot, moves the page to the WordPress trash (never a permanent delete, so its ID, menu items and SEO data come back) and deletes the local file once the site has trashed it. `lps page rollback` takes a removed page out of the trash and rewrites it from the snapshot.
