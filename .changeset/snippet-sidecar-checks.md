---
"@loopress/cli": patch
---

`lps snippet push` refuses a snippet sidecar with a wrong type (`"active": "0"` used to activate the snippet, `"priority": "5"` became 10) or an unknown key (`actve`, `nmae`), naming the file, instead of pushing defaults. An empty or missing description now stays empty on the site, instead of being filled with "Imported from <path>". A missing snippets directory reads as no snippet, so `lps snippet push` names the site snippets it leaves in place, and the next `lps push` still runs the snippet step after the last snippet file was deleted, when the last push or pull of snippets from this machine to that site saw some.
