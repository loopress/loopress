---
"@loopress/cli": patch
---

Menu files: a `warnings` key written by older pulls is accepted again and ignored, while any other unknown key is a failed push shown and counted as one (no more green line). A push whose `menu-locations.json` names no location the active theme registers says it was skipped, and `lps diff` compares only the registered locations.
