---
"@loopress/wordpress-plugin": patch
---

The plugin now records that the last push left no rollback snapshot, because it was over 1 MiB or its upload failed, so the CLI does not take an earlier snapshot for it.
