---
"@loopress/cli": patch
---

Interrupting `lps project config` while it creates the temporary admin account that installs Loopress Full now removes that account before exiting. It used to stay on the site if Ctrl+C came before the site had answered.
