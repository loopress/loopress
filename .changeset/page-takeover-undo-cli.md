---
"@loopress/cli": minor
---

`lps page rollback` gives back a page that `lps page push --overwrite` took over: its status, title, content and template, no longer managed by Loopress. The push and its dry run now name each takeover and what it changes, such as "take over contact (published, will become draft)". A page edited on the site while the push runs is no longer overwritten without `--overwrite`. Taking over a page needs the Loopress plugin of the same release: on an older one the push refuses it.
