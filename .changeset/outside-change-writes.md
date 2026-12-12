---
"@loopress/cli": patch
"@loopress/wordpress-plugin": patch
---

`lps form push` no longer strips `<script>`, `<style>`, `on*=` handlers or `javascript:` links from a form silently: it refuses, naming the form, each field and what would be removed, and `--overwrite` pushes it stripped. `lps form diff` shows the removal before any push. An option name with a space or a non-ASCII character is now written under its real name instead of its percent-encoded one, which created a new option on every push. `lps option add` refuses a name that starts or ends with a space.

Breaking: a site whose stored API namespace is a WordPress core one (such as `wp/v2` or `wp-site-health/v1`) now falls back to `loopress-api/v1` after the upgrade, so its routes move without a push. Choose a permitted namespace and update the consumers of those routes before upgrading.
