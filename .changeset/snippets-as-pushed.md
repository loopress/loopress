---
"@loopress/cli": patch
---

Snippets reach the site as the files say. A snippet or block file that is not UTF-8 is refused by `push`, `diff` and `validate` instead of being changed on the way. A CSS snippet without a `location` goes to `frontend` on a site with Code Snippets, which refused the old default (this needs the matching Loopress Full). A snippet the site refuses to activate now fails the push, with the reason, instead of being reported as pushed. An edit to an active Code Snippets snippet that declares a function no longer turns it off. A push writes the `.json` files as a pull does, so the next pull does not rewrite them (unless the snippet plugin ignores a value, like `insertMethod: "shortcode"` with Code Snippets), and a pull keeps their `$schema`.
