---
"@loopress/cli": patch
---

A site that answers a request with `200` and a WordPress error in the body (a security or cache plugin standing in front of the REST API) now fails that item with the error's message. Before, the CLI took the error as the answer: a push said "pushed" for a write the site never made, and a new snippet's files were renamed to `NaN-.php`.
