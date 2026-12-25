---
"@loopress/wordpress-plugin": minor
---

The logs no longer leave the site as written: known secrets (the site's own database password, keys and site token, tokens in a known format, passwords), emails and IP addresses are replaced by a placeholder such as `[redacted: email]`, in the **Logs** tab and in the `loopress/v1/logs` endpoint. Other personal data can remain. The log files on the server are unchanged.
