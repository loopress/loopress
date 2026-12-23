---
"@loopress/wordpress-plugin": patch
---

A hook or REST route file whose own code holds the text of the `ABSPATH` guard (in a string or a heredoc) now comes back from `lps hook pull` and `lps route pull` byte for byte. Before, every copy of that text was removed from the pulled file, which then no longer parsed.
