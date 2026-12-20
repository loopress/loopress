---
"@loopress/wordpress-plugin": patch
---

A site that runs Loopress from a source checkout (a dev site linked to the repo) is no longer offered plugin updates, and refuses a Loopress release if one is installed anyway. WordPress deletes the old plugin folder after an update, and that delete follows the link: it wiped the checkout, uncommitted work included.
