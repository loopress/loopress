---
"@loopress/wordpress-plugin": patch
"@loopress/cli": patch
---

An option holding a filled credential field (`client_secret`, `webhook_secret`, `secret_key`, `private_key`, `api_password`, `api_signature`, prefixed or not), such as PayPal or Stripe gateway settings, is now refused, so it no longer reaches your files. `option pull`, `diff` and `push` name it and go on with the other options. If Git already holds such a key, replace it at the provider.
