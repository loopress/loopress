---
"@loopress/cli": patch
---

Internal: the ACF, form, menu, snippet, post type, taxonomy, post meta, role, pattern, route and hook pulls now compute what they change (files to write and delete, files refused because of uncommitted changes or a missing Git repository) before writing anything, in one place shared by all of them. Messages, prompts, JSON output and exit codes are unchanged. A refused pull of these resources no longer writes and then puts back its files: it stops before the first write.
