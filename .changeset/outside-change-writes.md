---
"@loopress/cli": patch
"@loopress/wordpress-plugin": patch
---

`lps form push` no longer strips `<script>`, `<style>`, `on*=` handlers or `javascript:` links from a form silently: it refuses, naming the form, each field and what would be removed, and `--overwrite` pushes it stripped. `lps form diff` shows the removal before any push. An option name with a space or a non-ASCII character is now written under its real name instead of its percent-encoded one, which created a new option on every push. `api.namespace` refuses WordPress core's namespaces (`wp/*`, `oembed/*`, `wp-site-health/*`) and one another plugin registered on the site, so routes can no longer replace their endpoints.
