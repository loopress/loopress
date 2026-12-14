---
"@loopress/cli": minor
---

The account token is now read from `LOOPRESS_ACCOUNT_TOKEN`. `LOOPRESS_TOKEN` still works but prints a deprecation warning, and the token saved by `lps login` remains the last fallback.
