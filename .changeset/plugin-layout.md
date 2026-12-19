---
"@loopress/wordpress-plugin": patch
---

Internal layout of the plugin's PHP code: a feature keeps its files at its root unless several of one kind share a folder, the code both editions use moves to `src/Shared/`, and the guessing of which plugin owns an option moves out of `OptionsService` into its own class. No behavior change.
