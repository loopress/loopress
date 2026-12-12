---
"@loopress/cli": patch
---

Reads to a WordPress site no longer all start at once: a command that fetches many items (every tracked option, every ACF type, every resource of a diff) now keeps at most 6 requests in flight, so a large project does not flood a live site. Results and reported problems keep their order.
