---
"@loopress/cli": patch
"@loopress/mcp": patch
---

`lps snippet pull` skips a snippet whose location has no Loopress equivalent (a WPCode snippet before the content, or on a WooCommerce hook) and names it with that location. It used to write the type's default location, so pushing that untouched pull moved the snippet on the site. `lps diff` leaves such a snippet out too, rather than reporting it as missing from the repo, and `lps snippet push` refuses to move it out of that location unless `--overwrite`.
