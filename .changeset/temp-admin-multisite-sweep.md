---
"@loopress/wordpress-plugin": patch
---

On a multisite network, the sweep of leftover `lps-temp-*` administrators now deletes the network account too, instead of only removing it from the current site, unless another site of the network still uses it.
